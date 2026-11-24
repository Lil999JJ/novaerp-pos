import hashlib
import json
import re
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from functools import wraps
from typing import NamedTuple
from uuid import UUID

from django.contrib.auth import authenticate, login, logout
from django.contrib.auth.models import User
from django.conf import settings
from django.core.exceptions import RequestDataTooBig, ValidationError
from django.core.paginator import InvalidPage, Paginator
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.db.models import BooleanField, Case, Count, Exists, F, OuterRef, Q, Sum, Value, When
from django.http import JsonResponse
from django.middleware.csrf import get_token
from django.utils import timezone

from .audit import record_audit
from .ledger import sum_cents
from .mfa import LOGIN_CHALLENGE, pending_stage, stage_expiry
from .models import (
    AdministratorMFA, AuditEvent, CashMovement, Customer, CustomerCollectionRefund, CustomerReceivable, Payment, Product,
    Quote, QuoteLine, ReturnPayment, Sale, SaleLine, Shift, StockMovement,
)
from .session_access import SESSION_VERSION_KEY, session_version
from .rate_limits import allow, client_address, reset

CENT = Decimal("0.01")
ZERO = Decimal("0.00")


class CheckoutPayment(NamedTuple):
    method: Payment.Method
    amount: Decimal
    reference: str
    cash_received: Decimal | None


def error(message, status=400):
    return JsonResponse({"error": message}, status=status)


def csrf_rejected(request, reason=""):
    return error("La sesión cambió. Recarga la página e inténtalo de nuevo.", 403)


def admin_mfa_required(user):
    return settings.NOVAERP_REQUIRE_ADMIN_MFA and user.is_superuser and not AdministratorMFA.objects.filter(user=user).exists()


def endpoint(*methods, public=False, allow_mfa_setup=False):
    def decorate(view):
        @wraps(view)
        def wrapped(request, *args, **kwargs):
            if request.method not in methods:
                response = error("Método no permitido.", 405)
                response["Allow"] = ", ".join(methods)
            elif not public and not request.user.is_authenticated:
                response = error("Inicia sesión.", 401)
            elif not allow_mfa_setup and not public and admin_mfa_required(request.user):
                response = error("Configura la verificación en dos pasos para continuar.", 403)
            else:
                try:
                    response = view(request, *args, **kwargs)
                except (ValueError, InvalidOperation, KeyError, TypeError, RequestDataTooBig):
                    response = error("Revisa los campos y vuelve a intentarlo.")
            response["Cache-Control"] = "no-store"
            return response
        return wrapped
    return decorate


def body(request):
    if request.content_type != "application/json":
        raise ValueError("JSON requerido")
    data = json.loads(request.body)
    if not isinstance(data, dict):
        raise ValueError("Objeto requerido")
    return data


def money(value):
    amount = Decimal(str(value))
    if not amount.is_finite() or not ZERO <= amount <= Decimal("9999999999.99"):
        raise ValueError("Importe inválido")
    if amount != amount.quantize(CENT):
        raise ValueError("Importe inválido")
    return amount.quantize(CENT)


def string(value, limit):
    if not isinstance(value, str) or len(value.strip()) > limit:
        raise ValueError("Texto inválido")
    return value.strip()


def user_data(user):
    if not user.is_authenticated:
        return None
    return {
        "name": user.get_full_name() or user.get_username(),
        "manage_users": user.is_superuser,
        "mfa_enabled": user.is_superuser and AdministratorMFA.objects.filter(user=user).exists(),
        "mfa_setup_required": admin_mfa_required(user),
        "manage_inventory": user.has_perm("pos.add_product"),
        "change_products": user.has_perm("pos.change_product"),
        "sell": user.has_perm("pos.add_sale"),
        "view_sales": user.has_perm("pos.view_sale"),
        "view_shift_closings": user.has_perm("pos.view_shift"),
        "view_audit_log": user.has_perm("pos.view_auditevent"),
        "view_payables": user.has_perm("pos.view_supplierpayable"),
        "add_payable": user.has_perm("pos.add_supplierpayable"),
        "add_payable_payment": user.has_perm("pos.add_supplierpayablepayment"),
        "view_receivables": user.has_perm("pos.view_customerreceivable"),
        "add_receivable_payment": user.has_perm("pos.add_customerreceivablepayment"),
        "sell_on_credit": user.has_perms(("pos.add_sale", "pos.add_customerreceivable")),
        "view_customers": user.has_perm("pos.view_customer"),
        "add_customer": user.has_perm("pos.add_customer"),
        "change_customer": user.has_perm("pos.change_customer"),
        "view_quotes": user.has_perm("pos.view_quote"),
        "add_quote": user.has_perm("pos.add_quote"),
        "view_suppliers": user.has_perm("pos.view_supplier"),
        "add_supplier": user.has_perm("pos.add_supplier"),
        "change_supplier": user.has_perm("pos.change_supplier"),
        "view_purchases": user.has_perm("pos.view_purchaseorder"),
        "add_purchase": user.has_perms(("pos.add_purchaseorder", "pos.view_supplier")),
        "receive_purchase": user.has_perm("pos.add_purchasereceipt"),
        "return_purchase": user.has_perm("pos.add_purchasereturn"),
        "add_supplier_credit": user.has_perm("pos.add_suppliercreditnote"),
        "view_movements": user.has_perm("pos.view_stockmovement"),
        "view_stock_counts": user.has_perm("pos.view_stockcount"),
        "add_stock_count": user.has_perm("pos.add_stockcount"),
        "review_stock_count": user.has_perm("pos.change_stockcount"),
        "return_sales": user.has_perms(("pos.view_sale", "pos.add_sale", "pos.add_salereturn")),
        "view_reconciliation": user.has_perm("pos.view_paymentreconciliation"),
        "confirm_payment": user.has_perm("pos.add_paymentreconciliation"),
    }


@endpoint("GET", public=True)
def session(request):
    payload = {"user": user_data(request.user), "csrf": get_token(request)}
    if not request.user.is_authenticated and pending_stage(request, LOGIN_CHALLENGE):
        payload["mfa_required"] = True
    return JsonResponse(payload)


@endpoint("POST", public=True)
def sign_in(request):
    request.session.pop(LOGIN_CHALLENGE, None)
    data = body(request)
    username = string(data["username"], 150)
    password = string_password(data["password"])
    account_key = username.casefold()
    if not allow("login-origin", client_address(request), 40, 300) or not allow("login-account", account_key, 8, 300):
        return error("Demasiados intentos. Espera cinco minutos.", 429)
    user = authenticate(request, username=username, password=password)
    if user is None:
        return error("Usuario o contraseña incorrectos.", 401)
    with transaction.atomic():
        current = User.objects.select_for_update().filter(pk=user.pk, is_active=True, password=user.password).first()
        if current is None:
            return error("Usuario o contraseña incorrectos.", 401)
        version = session_version(current.pk)
        if AdministratorMFA.objects.filter(user=current).exists():
            logout(request)
            request.session[LOGIN_CHALLENGE] = {
                "user": current.pk, "backend": user.backend, "auth_hash": current.get_session_auth_hash(),
                "version": version, "expires": stage_expiry(), "throttle_account": account_key,
            }
            return JsonResponse({"user": None, "csrf": get_token(request), "mfa_required": True})
        login(request, current, backend=user.backend)
        request.session[SESSION_VERSION_KEY] = version
    reset("login-account", account_key)
    return JsonResponse({"user": user_data(current), "csrf": get_token(request)})


def string_password(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 1024:
        raise ValueError("Contraseña inválida")
    return value


@endpoint("POST", allow_mfa_setup=True)
def sign_out(request):
    logout(request)
    return JsonResponse({"user": None, "csrf": get_token(request)})


PRODUCT_FIELDS = ("id", "sku", "name", "barcode", "price", "stock", "tax_rate", "active")


def product_fields(data):
    sku, name = string(data["sku"], 48), string(data["name"], 140)
    barcode = string(data.get("barcode", ""), 48) or None
    price, tax_rate = money(data["price"]), money(data.get("tax_rate", 0))
    if not sku or not name or any("\x00" in value for value in (sku, name, barcode or "")):
        raise ValueError("Completa el SKU y el nombre con valores válidos.")
    if price <= ZERO or tax_rate > 100:
        raise ValueError("Revisa el precio y el porcentaje de ITBIS.")
    return {"sku": sku, "name": name, "barcode": barcode, "price": price, "tax_rate": tax_rate}


@endpoint("GET", "POST")
def products(request):
    if request.method == "GET":
        catalog = Product.objects.all()
        if request.GET.get("include_inactive") == "1":
            if not (request.user.has_perm("pos.change_product") or request.user.has_perm("pos.view_stockmovement")):
                return error("No tienes permiso para consultar productos inactivos.", 403)
        else:
            catalog = catalog.filter(active=True)
        return JsonResponse({"products": list(catalog.values(*PRODUCT_FIELDS))})
    if not request.user.has_perm("pos.add_product"):
        return error("No tienes permiso para registrar productos.", 403)
    data = body(request)
    try:
        fields = product_fields(data)
    except ValueError as exc:
        return error(str(exc))
    stock = data["stock"]
    if type(stock) is not int or not 0 <= stock <= 1000000:
        return error("Revisa el stock inicial.")
    try:
        with transaction.atomic():
            product = Product.objects.create(stock=stock, **fields)
            if stock:
                StockMovement.objects.create(
                    product=product, actor=request.user, kind=StockMovement.Kind.OPENING,
                    delta=stock, balance=stock,
                )
    except IntegrityError:
        return error("El SKU o código de barras ya existe.", 409)
    return JsonResponse({"id": product.id, "product": {field: getattr(product, field) for field in PRODUCT_FIELDS}}, status=201)


@endpoint("POST")
def product_detail(request, product_id):
    if not request.user.has_perm("pos.change_product"):
        return error("No tienes permiso para editar productos.", 403)
    data = body(request)
    if "stock" in data or type(data.get("active")) is not bool:
        return error("Selecciona un estado válido. Las existencias se ajustan desde Movimientos.")
    try:
        fields = {**product_fields(data), "active": data["active"]}
    except ValueError as exc:
        return error(str(exc))
    try:
        with transaction.atomic():
            product = Product.objects.filter(pk=product_id)
            if not product.update(**fields):
                return error("No encontramos el producto.", 404)
            details = product.values(*PRODUCT_FIELDS).get()
    except IntegrityError:
        return error("El SKU o código de barras ya existe.", 409)
    return JsonResponse({"product": details})


def pending_payment_voids(cutoff=None):
    voids = ReturnPayment.objects.filter(original_id=OuterRef("pk"), voided=True)
    if cutoff is not None:
        return voids.filter(sale_return__created_at__lte=cutoff)
    return voids


def shift_data(current):
    if current is None:
        return None
    pending = Q(pending=True)
    if current.closed_at:
        pending |= Q(reconciliation__confirmed_at__gt=current.closed_at)
    payments = {
        (row["method"], row["pending_at_cutoff"]): row["total"]
        for row in Payment.objects.filter(
            sale__shift=current,
        ).filter(~Exists(pending_payment_voids(current.closed_at))).annotate(
            pending_at_cutoff=Case(
                When(pending, then=Value(True)), default=Value(False), output_field=BooleanField(),
            ),
        ).values("method", "pending_at_cutoff").annotate(total=Sum("amount"))
    }
    refunds = {
        row["original__method"]: row["total"]
        for row in ReturnPayment.objects.filter(sale_return__shift=current, voided=False)
        .values("original__method").annotate(total=Sum("amount"))
    }
    for row in CustomerCollectionRefund.objects.filter(sale_return__shift=current).values(
        "payment__method",
    ).annotate(total=Sum("amount_cents")):
        method = row["payment__method"]
        refunds[method] = refunds.get(method, ZERO) + Decimal(row["total"]) / 100
    voided = {
        row["original__method"]: row["total"]
        for row in ReturnPayment.objects.filter(sale_return__shift=current, voided=True)
        .values("original__method").annotate(total=Sum("amount"))
    }
    payment_totals = [
        {
            "method": method,
            "confirmed": payments.get((method, False), ZERO),
            "pending": payments.get((method, True), ZERO),
            "refunded": refunds.get(method, ZERO),
            "voided": voided.get(method, ZERO),
        }
        for method in Payment.Method.values
    ]
    sales_totals = Sale.objects.filter(shift=current).aggregate(
        sale_count=Count("id"), sales_total=Sum("total", default=ZERO),
    )
    cash_refunds = refunds.get(Payment.Method.CASH, ZERO)
    cash_collections = Decimal(sum_cents(current.customer_collections)) / 100
    movements = current.cash_movements.aggregate(
        cash_in=Sum("amount", filter=Q(direction=CashMovement.Direction.IN), default=ZERO),
        cash_out=Sum("amount", filter=Q(direction=CashMovement.Direction.OUT), default=ZERO),
    )
    expected = (
        current.opening_cash + payments.get((Payment.Method.CASH, False), ZERO) - cash_refunds
        + movements["cash_in"] - movements["cash_out"] + cash_collections
    )
    closed_movements = list(current.cash_movements.order_by("id").values(
        "id", "direction", "amount", "reason", "created_at",
    )) if current.closed_at else []
    return {
        "id": current.id, "opened_at": current.opened_at,
        "opening_cash": current.opening_cash, "expected_cash": expected,
        "counted_cash": current.counted_cash, "closed_at": current.closed_at,
        "difference": current.counted_cash - expected if current.counted_cash is not None else None,
        "payment_totals": payment_totals,
        "refunded_total": sum(refunds.values(), ZERO),
        "refunded_cash": cash_refunds,
        "cash_collections": cash_collections,
        "voided_total": sum(voided.values(), ZERO),
        "cash_movements": closed_movements,
        **movements,
        **sales_totals,
    }


@endpoint("GET", "POST")
def shift(request):
    if not request.user.has_perm("pos.add_sale"):
        return error("No tienes permiso de caja.", 403)
    cashier_shifts = Shift.objects.filter(cashier=request.user)
    shifts = cashier_shifts.filter(closed_at__isnull=True)
    if request.method == "GET":
        current = shifts.first()
        previous = None if current else cashier_shifts.filter(
            closed_at__isnull=False,
        ).order_by("-closed_at", "-id").first()
        return JsonResponse({"shift": shift_data(current), "last_closed": shift_data(previous)})
    data = body(request)
    amount = money(data["amount"])
    with transaction.atomic():
        User.objects.select_for_update().get(pk=request.user.pk)
        current = shifts.select_for_update().first()
        if data["action"] == "open" and current is None:
            current = Shift.objects.create(cashier=request.user, opening_cash=amount)
        elif (
            data["action"] == "close" and current is not None
            and data.get("shift_id", current.id) == current.id
        ):
            current.counted_cash = amount
            current.closed_at = timezone.now()
            current.save(update_fields=["counted_cash", "closed_at"])
        else:
            return error("El turno cambió. Actualiza la caja.", 409)
        return JsonResponse({"shift": shift_data(current)})


@endpoint("POST")
def cash_movement(request):
    if not request.user.has_perm("pos.add_sale"):
        return error("No tienes permiso para registrar movimientos de caja.", 403)
    data = body(request)
    shift_id = object_id(data["shift_id"])
    reference = UUID(str(data["reference"]))
    direction = CashMovement.Direction(data["direction"])
    amount = money(data["amount"])
    reason = string(data["reason"], 180)
    if amount <= ZERO or not reason or "\x00" in reason:
        return error("Escribe un importe mayor a cero y el motivo del movimiento.")

    with transaction.atomic():
        User.objects.select_for_update().get(pk=request.user.pk)
        current = Shift.objects.select_for_update().filter(pk=shift_id, cashier=request.user).first()
        if current is None:
            return error("No encontramos tu turno de caja.", 404)
        existing = current.cash_movements.filter(reference=reference).first()
        if existing:
            if (existing.direction, existing.amount, existing.reason) != (direction, amount, reason):
                return error("Esta solicitud ya se usó para otro movimiento.", 409)
            return JsonResponse({"id": existing.id})
        if current.closed_at:
            return error("El turno ya cerró. Actualiza la caja.", 409)
        if direction == CashMovement.Direction.OUT and amount > shift_data(current)["expected_cash"]:
            return error("La salida supera el efectivo esperado en caja.", 409)
        movement = current.cash_movements.create(
            reference=reference, direction=direction, amount=amount, reason=reason,
        )
        return JsonResponse({"id": movement.id}, status=201)


@endpoint("GET")
def shift_closings(request):
    if not request.user.has_perm("pos.view_shift"):
        return error("No tienes permiso para consultar los cierres de caja.", 403)
    try:
        start, stop = local_date_bounds(request.GET)
    except ValueError as exc:
        return error(str(exc))
    shifts = Shift.objects.filter(closed_at__isnull=False)
    if start:
        shifts = shifts.filter(closed_at__gte=start)
    if stop:
        shifts = shifts.filter(closed_at__lt=stop)
    cashier = string(request.GET.get("cashier", ""), 150)
    if "\x00" in cashier:
        return error("Escribe un usuario de caja válido.")
    if cashier:
        shifts = shifts.filter(cashier__username__icontains=cashier)
    rows = shifts.order_by("-closed_at", "-id").values(
        "id", "opened_at", "closed_at", "counted_cash", cashier_username=F("cashier__username"),
    )
    try:
        page = Paginator(rows, 25).page(request.GET.get("page", 1))
    except InvalidPage:
        return error("La página solicitada no es válida.")
    return JsonResponse({"shifts": list(page), "has_next": page.has_next()})


@endpoint("GET")
def shift_closing_detail(request, shift_id):
    if not request.user.has_perm("pos.view_shift"):
        return error("No tienes permiso para consultar los cierres de caja.", 403)
    current = Shift.objects.select_related("cashier").filter(pk=shift_id, closed_at__isnull=False).first()
    if current is None:
        return error("No encontramos el cierre de caja.", 404)
    return JsonResponse({"shift": {**shift_data(current), "cashier_username": current.cashier.username}})


def sale_data(sale):
    payments = list(sale.payments.annotate(voided=Exists(pending_payment_voids())).order_by("id").values(
        "method", "amount", "reference", "pending", "cash_received", "voided",
    ))
    for payment in payments:
        received = payment["cash_received"]
        payment["cash_change"] = received - payment["amount"] if received is not None else None
    return {
        "id": sale.id, "created_at": sale.created_at, "total": sale.total,
        "subtotal": sale.subtotal, "tax": sale.tax,
        "customer_name": sale.customer_name, "quote_id": sale.quote_id,
        "credit_due_on": sale.receivable.due_on if hasattr(sale, "receivable") else None,
        "lines": list(sale.lines.order_by("id").values("name", "unit_price", "quantity", "tax")),
        "payments": payments,
    }


def sales_visible_to(user):
    if user.has_perm("pos.view_sale"):
        return Sale.objects.all()
    if user.has_perm("pos.add_sale"):
        return Sale.objects.filter(shift__cashier=user)
    return None


@endpoint("GET")
def sale_detail(request, sale_id):
    visible_sales = sales_visible_to(request.user)
    if visible_sales is None:
        return error("No tienes permiso de ventas.", 403)
    sale = visible_sales.filter(pk=sale_id).first()
    if sale is None:
        return error("No encontramos la venta.", 404)
    return JsonResponse({"sale": sale_data(sale)})


def item_quantities(items):
    if not isinstance(items, list) or not 1 <= len(items) <= 100:
        raise ValueError("Carrito inválido")
    quantities = {}
    for row in items:
        if not isinstance(row, dict):
            raise ValueError("Producto inválido")
        product_id, quantity = row["product"], row["quantity"]
        if type(product_id) is not int or product_id < 1 or product_id > 2**63 - 1:
            raise ValueError("Producto inválido")
        if type(quantity) is not int or not 1 <= quantity <= 10000 or product_id in quantities:
            raise ValueError("Cantidad inválida")
        quantities[product_id] = quantity
    return quantities


def checkout_payments(entries):
    if not isinstance(entries, list) or not 1 <= len(entries) <= 8:
        raise ValueError("Pagos inválidos")
    payments = []
    for row in entries:
        if not isinstance(row, dict):
            raise ValueError("Pago inválido")
        method = Payment.Method(row["method"])
        amount = money(row["amount"])
        reference = string(row.get("reference", ""), 80)
        if amount <= ZERO or (method != Payment.Method.CASH and not reference):
            raise ValueError("Pago inválido")
        received = money(row["cash_received"]) if row.get("cash_received") is not None else None
        if received is not None and (method != Payment.Method.CASH or received < amount):
            raise ValueError("Efectivo recibido inválido")
        payments.append(CheckoutPayment(method, amount, reference, received))
    return payments


def object_id(value):
    if type(value) is not int or not 1 <= value <= 2**63 - 1:
        raise ValueError("Identificador inválido")
    return value


def product_amount(price, tax_rate, quantity):
    net = price * quantity
    return net, (net * tax_rate / 100).quantize(CENT, rounding=ROUND_HALF_UP)


CONTACT_FIELDS = ("id", "name", "document", "email", "phone")


def normalized_document(value):
    document = re.sub(r"[-\s]", "", value)
    return document if not document or re.fullmatch(r"(?:[0-9]{9}|[0-9]{11})", document) else None


def save_contact(request, contact, response_key, conflict_message):
    data = body(request)
    name = string(data["name"], 140)
    document = normalized_document(string(data.get("document", ""), 24))
    email = string(data.get("email", ""), 254)
    phone = string(data.get("phone", ""), 32)
    if not name or document is None or "\x00" in name or "\x00" in phone:
        return error("Escribe un nombre y revisa el RNC o la cédula.")
    if email:
        try:
            validate_email(email)
        except ValidationError:
            return error("Revisa el correo electrónico.")
    created = contact.pk is None
    contact.name, contact.document = name, document or None
    contact.email, contact.phone = email, phone
    try:
        with transaction.atomic():
            contact.save()
    except IntegrityError:
        return error(conflict_message, 409)
    return JsonResponse(
        {response_key: {field: getattr(contact, field) for field in CONTACT_FIELDS}},
        status=201 if created else 200,
    )


@endpoint("GET", "POST")
def customers(request):
    if request.method == "POST":
        if not request.user.has_perm("pos.add_customer"):
            return error("No tienes permiso para registrar clientes.", 403)
        return save_contact(request, Customer(), "customer", "Ya existe un cliente con ese documento.")
    if not request.user.has_perm("pos.view_customer"):
        return error("No tienes permiso para consultar clientes.", 403)
    search = string(request.GET.get("q", ""), 140)
    rows = Customer.objects.all()
    if search:
        document = re.sub(r"[-\s]", "", search)
        matches = Q(name__icontains=search) | Q(email__icontains=search)
        if document and document.isascii() and document.isdigit():
            matches |= Q(document__startswith=document)
        rows = rows.filter(matches)
    return JsonResponse({"customers": list(rows.values(*CONTACT_FIELDS)[:100])})


@endpoint("POST")
def customer_detail(request, customer_id):
    if not request.user.has_perm("pos.change_customer"):
        return error("No tienes permiso para modificar clientes.", 403)
    customer = Customer.objects.filter(pk=customer_id).first()
    if customer is None:
        return error("No encontramos el cliente.", 404)
    return save_contact(request, customer, "customer", "Ya existe un cliente con ese documento.")


def quote_rows():
    return Quote.objects.annotate(sale_id=F("sale__id"))


def quote_data(quote):
    return {
        "id": quote.id, "customer_name": quote.customer_name, "created_at": quote.created_at,
        "expires_on": quote.expires_on, "sale_id": quote.sale_id,
        "expired": quote.expires_on < timezone.localdate(), "subtotal": quote.subtotal,
        "tax": quote.tax, "total": quote.total,
        "lines": list(quote.lines.order_by("id").values("name", "unit_price", "quantity", "tax")),
    }


@endpoint("GET", "POST")
def quotes(request):
    if request.method == "GET":
        if not request.user.has_perm("pos.view_quote"):
            return error("No tienes permiso para consultar cotizaciones.", 403)
        today = timezone.localdate()
        rows = list(quote_rows().order_by("-id").values(
            "id", "customer_name", "created_at", "expires_on", "total", "sale_id",
        )[:100])
        for row in rows:
            row["expired"] = row["expires_on"] < today
        return JsonResponse({"quotes": rows})
    if not request.user.has_perms(("pos.add_quote", "pos.view_customer")):
        return error("No tienes permiso para crear cotizaciones.", 403)
    data = body(request)
    customer = Customer.objects.filter(pk=object_id(data["customer_id"])).first()
    if customer is None:
        return error("No encontramos el cliente.", 404)
    expires_on = date.fromisoformat(data["expires_on"])
    if expires_on < timezone.localdate():
        return error("La fecha de vencimiento no puede estar en el pasado.")
    quantities = item_quantities(data["items"])
    products = list(Product.objects.filter(id__in=quantities, active=True).order_by("id"))
    if len(products) != len(quantities):
        return error("Hay productos que ya no están disponibles.", 409)
    lines, subtotal, tax = [], ZERO, ZERO
    for product in products:
        quantity = quantities[product.id]
        net, line_tax = product_amount(product.price, product.tax_rate, quantity)
        subtotal += net
        tax += line_tax
        lines.append(QuoteLine(
            product=product, name=product.name, unit_price=product.price, quantity=quantity, tax=line_tax,
        ))
    total = money(subtotal + tax)
    with transaction.atomic():
        quote = Quote.objects.create(
            customer=customer, customer_name=customer.name, created_by=request.user,
            expires_on=expires_on, subtotal=subtotal, tax=tax, total=total,
        )
        for line in lines:
            line.quote = quote
        QuoteLine.objects.bulk_create(lines)
    quote.sale_id = None
    return JsonResponse({"quote": quote_data(quote)}, status=201)


@endpoint("GET")
def quote_detail(request, quote_id):
    if not request.user.has_perm("pos.view_quote"):
        return error("No tienes permiso para consultar cotizaciones.", 403)
    quote = quote_rows().filter(pk=quote_id).first()
    if quote is None:
        return error("No encontramos la cotización.", 404)
    return JsonResponse({"quote": quote_data(quote)})


def local_date_bounds(params):
    try:
        start = date.fromisoformat(params["start"]) if params.get("start") else None
        end = date.fromisoformat(params["end"]) if params.get("end") else None
    except ValueError as exc:
        raise ValueError("Selecciona fechas válidas para el historial.") from exc
    if start and end and start > end:
        raise ValueError("La fecha Desde debe ser anterior o igual a la fecha Hasta.")
    local_zone = timezone.get_default_timezone()
    return (
        datetime.combine(start, time.min, local_zone) if start else None,
        datetime.combine(end + timedelta(days=1), time.min, local_zone) if end and end < date.max else None,
    )


@endpoint("GET")
def audit_history(request):
    if not request.user.has_perm("pos.view_auditevent"):
        return error("No tienes permiso para consultar la bitácora.", 403)
    filters = request.GET
    try:
        start, stop = local_date_bounds(filters)
    except ValueError as exc:
        return error(str(exc))
    action = filters.get("action", "")
    if action and action not in AuditEvent.Action.values:
        return error("Selecciona una acción válida.")
    actor = string(filters.get("actor", ""), 150)
    if "\x00" in actor:
        return error("Escribe un usuario válido.")

    events = AuditEvent.objects.order_by("-id")
    if action:
        events = events.filter(action=action)
    if actor:
        events = events.filter(actor_username__icontains=actor)
    if start:
        events = events.filter(occurred_at__gte=start)
    if stop:
        events = events.filter(occurred_at__lt=stop)
    fields = ("id", "occurred_at", "action", "actor_username", "subject_id", "subject_label", "detail")
    try:
        page = Paginator(events.values(*fields), 50).page(filters.get("page", 1))
    except InvalidPage:
        return error("La página solicitada no es válida.")
    return JsonResponse({"events": list(page), "actions": dict(AuditEvent.Action.choices), "has_next": page.has_next()})


def sale_history(request):
    sales_query = sales_visible_to(request.user)
    if sales_query is None:
        return error("No tienes permiso de ventas.", 403)

    params = request.GET
    try:
        start, stop = local_date_bounds(params)
    except ValueError as exc:
        return error(str(exc))
    if start:
        sales_query = sales_query.filter(created_at__gte=start)
    if stop:
        sales_query = sales_query.filter(created_at__lt=stop)

    search = string(params.get("q", ""), 140)
    if "\x00" in search:
        return error("Escribe un ticket o un nombre de cliente válido.")
    if search:
        match = Q(customer_name__icontains=search)
        ticket = search.removeprefix("#")
        if re.fullmatch(r"[0-9]{1,19}", ticket) and int(ticket) <= 2**63 - 1:
            match |= Q(pk=int(ticket))
        sales_query = sales_query.filter(match)

    before = params.get("before")
    if before is not None:
        if not re.fullmatch(r"[0-9]{1,19}", before) or not 1 <= int(before) <= 2**63 - 1:
            return error("La página solicitada no es válida.")
        sales_query = sales_query.filter(pk__lt=int(before))

    page_size = 100
    rows = list(sales_query.order_by("-pk").values("id", "created_at", "total", "customer_name")[:page_size + 1])
    next_before = str(rows[page_size - 1]["id"]) if len(rows) > page_size else None
    return JsonResponse({"sales": rows[:page_size], "next_before": next_before})


@endpoint("GET", "POST")
def sales(request):
    if request.method == "GET":
        return sale_history(request)
    if not request.user.has_perm("pos.add_sale"):
        return error("No tienes permiso de caja.", 403)
    data = body(request)
    reference = UUID(str(data["reference"]))
    quote_id = object_id(data["quote_id"]) if data.get("quote_id") is not None else None
    customer_id = object_id(data["customer_id"]) if data.get("customer_id") is not None else None
    if quote_id and (customer_id or "items" in data):
        return error("La cotización ya contiene el cliente y los productos.")
    if (quote_id and not request.user.has_perm("pos.view_quote")) or (
        customer_id and not request.user.has_perm("pos.view_customer")
    ):
        return error("No tienes permiso para usar este registro.", 403)
    quantities = {} if quote_id else item_quantities(data["items"])
    credit_due = date.fromisoformat(data["credit_due_on"]) if data.get("credit_due_on") is not None else None
    if credit_due:
        if not request.user.has_perm("pos.add_customerreceivable"):
            return error("No tienes permiso para registrar ventas a crédito.", 403)
        if data.get("payments", []) != [] or not (customer_id or quote_id):
            return error("Selecciona un cliente y registra el total como crédito.")
        payments = []
    else:
        payments = checkout_payments(data["payments"])
    # The original payment tuple keeps existing checkout references valid.
    operation = [sorted(quantities.items()), [payment[:3] for payment in payments]]
    if quote_id or customer_id:
        operation.append({"quote": quote_id, "customer": customer_id})
    if any(payment.cash_received is not None for payment in payments):
        operation.append({"cash_received": [payment.cash_received for payment in payments]})
    if credit_due:
        operation.append({"credit_due_on": credit_due})
    signature = json.dumps(operation, default=str)
    fingerprint = hashlib.sha256(signature.encode()).hexdigest()
    with transaction.atomic():
        User.objects.select_for_update().get(pk=request.user.pk)
        existing = Sale.objects.filter(reference=reference, shift__cashier=request.user).first()
        if existing:
            if existing.fingerprint != fingerprint:
                return error("Esta solicitud ya se usó con otros datos.", 409)
            return JsonResponse({"sale": sale_data(existing)})
        if credit_due and credit_due < timezone.localdate():
            return error("El vencimiento del crédito debe ser hoy o posterior.")
        current = Shift.objects.select_for_update().filter(
            cashier=request.user, closed_at__isnull=True,
        ).first()
        if current is None:
            return error("Abre un turno antes de cobrar.", 409)
        quote_lines = {}
        customer_name = ""
        if quote_id:
            quote = Quote.objects.select_for_update().filter(pk=quote_id).first()
            if quote is None:
                return error("No encontramos la cotización.", 404)
            if quote.expires_on < timezone.localdate() or Sale.objects.filter(quote=quote).exists():
                return error("La cotización está vencida o ya se convirtió en una venta.", 409)
            quote_lines = {line.product_id: line for line in quote.lines.all()}
            quantities = {product_id: line.quantity for product_id, line in quote_lines.items()}
            customer_id, customer_name = quote.customer_id, quote.customer_name
        elif customer_id:
            customer = Customer.objects.filter(pk=customer_id).first()
            if customer is None:
                return error("No encontramos el cliente.", 404)
            customer_name = customer.name
        available = list(Product.objects.select_for_update().filter(
            id__in=quantities, active=True,
        ).order_by("pk"))
        if len(available) != len(quantities):
            return error("Hay productos que ya no están disponibles.", 409)
        lines, subtotal, tax = [], ZERO, ZERO
        for product in available:
            quantity = quantities[product.id]
            if product.stock < quantity:
                return error(f"Stock insuficiente para {product.name}.", 409)
            quoted = quote_lines.get(product.id)
            if quoted:
                name, unit_price = quoted.name, quoted.unit_price
                net, line_tax = unit_price * quantity, quoted.tax
            else:
                name, unit_price = product.name, product.price
                net, line_tax = product_amount(unit_price, product.tax_rate, quantity)
            subtotal += net
            tax += line_tax
            lines.append(SaleLine(
                product=product, name=name, quantity=quantity, unit_price=unit_price,
                tax=line_tax,
            ))
            product.stock -= quantity
        total = money(subtotal + tax)
        if not credit_due and sum(payment.amount for payment in payments) != total:
            return error(f"Los pagos deben sumar RD$ {total}.")
        try:
            with transaction.atomic():
                sale = Sale.objects.create(
                    shift=current, reference=reference, fingerprint=fingerprint,
                    quote_id=quote_id, customer_id=customer_id, customer_name=customer_name,
                    subtotal=subtotal, tax=tax, total=total,
                )
        except IntegrityError:
            return error("La referencia de esta operación ya está en uso.", 409)
        for line in lines:
            line.sale = sale
        SaleLine.objects.bulk_create(lines)
        Product.objects.bulk_update(available, ["stock"])
        StockMovement.objects.bulk_create([
            StockMovement(
                product=product, actor=request.user, kind=StockMovement.Kind.SALE,
                delta=-quantities[product.id], balance=product.stock, sale=sale,
            )
            for product in available
        ])
        Payment.objects.bulk_create([
            Payment(
                sale=sale, method=payment.method, amount=payment.amount,
                reference=payment.reference, cash_received=payment.cash_received,
                pending=payment.method in {Payment.Method.DEPOSIT, Payment.Method.TRANSFER},
            )
            for payment in payments
        ])
        if credit_due:
            CustomerReceivable.objects.create(sale=sale, amount_cents=int(total * 100), due_on=credit_due)
            record_audit(AuditEvent.Action.CREDIT_SALE, request.user, sale.pk, f"Venta #{sale.pk}", f"RD$ {total:.2f} · Vence {credit_due}")
        return JsonResponse({"sale": sale_data(sale)}, status=201)

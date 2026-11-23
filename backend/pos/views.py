import hashlib
import json
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from functools import wraps
from uuid import UUID

from django.contrib.auth import authenticate, login, logout
from django.contrib.auth.models import User
from django.core.cache import cache
from django.core.exceptions import RequestDataTooBig
from django.db import IntegrityError, transaction
from django.db.models import Count, Sum
from django.http import JsonResponse
from django.middleware.csrf import get_token
from django.utils import timezone

from .models import Payment, Product, Sale, SaleLine, Shift

CENT = Decimal("0.01")
ZERO = Decimal("0.00")


def error(message, status=400):
    return JsonResponse({"error": message}, status=status)


def csrf_rejected(request, reason=""):
    return error("La sesión cambió. Recarga la página e inténtalo de nuevo.", 403)


def endpoint(*methods, public=False):
    def decorate(view):
        @wraps(view)
        def wrapped(request, *args, **kwargs):
            if request.method not in methods:
                response = error("Método no permitido.", 405)
                response["Allow"] = ", ".join(methods)
            elif not public and not request.user.is_authenticated:
                response = error("Inicia sesión.", 401)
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
        "manage_inventory": user.has_perm("pos.add_product"),
        "sell": user.has_perm("pos.add_sale"),
        "view_sales": user.has_perm("pos.view_sale"),
    }


@endpoint("GET", public=True)
def session(request):
    return JsonResponse({"user": user_data(request.user), "csrf": get_token(request)})


@endpoint("POST", public=True)
def sign_in(request):
    data = body(request)
    username = string(data["username"], 150)
    password = string_password(data["password"])
    ip = request.META.get("REMOTE_ADDR", "")
    # The local cache is adequate for the single-process pilot.
    key = "login:" + hashlib.sha256(f"{ip}:{username.casefold()}".encode()).hexdigest()
    cache.add(key, 0, 300)
    try:
        attempts = cache.incr(key)
    except ValueError:
        cache.set(key, 1, 300)
        attempts = 1
    if attempts > 8:
        return error("Demasiados intentos. Espera cinco minutos.", 429)
    user = authenticate(request, username=username, password=password)
    if user is None:
        return error("Usuario o contraseña incorrectos.", 401)
    cache.delete(key)
    login(request, user)
    return JsonResponse({"user": user_data(user), "csrf": get_token(request)})


def string_password(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 1024:
        raise ValueError("Contraseña inválida")
    return value


@endpoint("POST")
def sign_out(request):
    logout(request)
    return JsonResponse({"user": None, "csrf": get_token(request)})


@endpoint("GET", "POST")
def products(request):
    if request.method == "GET":
        rows = Product.objects.filter(active=True).values(
            "id", "sku", "name", "barcode", "price", "stock", "tax_rate",
        )
        return JsonResponse({"products": list(rows)})
    if not request.user.has_perm("pos.add_product"):
        return error("No tienes permiso para registrar productos.", 403)
    data = body(request)
    sku, name = string(data["sku"], 48), string(data["name"], 140)
    barcode = string(data.get("barcode", ""), 48) or None
    stock, price, tax_rate = data["stock"], money(data["price"]), money(data.get("tax_rate", 0))
    if not sku or not name or type(stock) is not int or not 0 <= stock <= 1000000:
        return error("Completa el SKU, nombre y stock inicial.")
    if price <= ZERO or tax_rate > 100:
        return error("Revisa el precio y el porcentaje de ITBIS.")
    try:
        product = Product.objects.create(
            sku=sku, name=name, barcode=barcode, stock=stock, price=price, tax_rate=tax_rate,
        )
    except IntegrityError:
        return error("El SKU o código de barras ya existe.", 409)
    return JsonResponse({"id": product.id}, status=201)


def shift_data(current):
    if current is None:
        return None
    payments = {
        (row["method"], row["pending"]): row["total"]
        for row in Payment.objects.filter(sale__shift=current)
        .values("method", "pending").annotate(total=Sum("amount"))
    }
    payment_totals = [
        {
            "method": method,
            "confirmed": payments.get((method, False), ZERO),
            "pending": payments.get((method, True), ZERO),
        }
        for method in Payment.Method.values
    ]
    sales_totals = Sale.objects.filter(shift=current).aggregate(
        sale_count=Count("id"), sales_total=Sum("total", default=ZERO),
    )
    expected = current.opening_cash + payments.get((Payment.Method.CASH, False), ZERO)
    return {
        "id": current.id, "opened_at": current.opened_at,
        "opening_cash": current.opening_cash, "expected_cash": expected,
        "counted_cash": current.counted_cash, "closed_at": current.closed_at,
        "difference": current.counted_cash - expected if current.counted_cash is not None else None,
        "payment_totals": payment_totals,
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


def sale_data(sale):
    return {
        "id": sale.id, "created_at": sale.created_at, "total": sale.total,
        "subtotal": sale.subtotal, "tax": sale.tax,
        "lines": list(sale.lines.order_by("id").values("name", "unit_price", "quantity", "tax")),
        "payments": list(sale.payments.order_by("id").values(
            "method", "amount", "reference", "pending",
        )),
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


def checkout_data(data):
    if not isinstance(data["items"], list) or not 1 <= len(data["items"]) <= 100:
        raise ValueError("Carrito inválido")
    quantities = {}
    for row in data["items"]:
        if not isinstance(row, dict):
            raise ValueError("Producto inválido")
        product_id, quantity = row["product"], row["quantity"]
        if type(product_id) is not int or product_id < 1 or product_id > 2**63 - 1:
            raise ValueError("Producto inválido")
        if type(quantity) is not int or not 1 <= quantity <= 10000 or product_id in quantities:
            raise ValueError("Cantidad inválida")
        quantities[product_id] = quantity
    if not isinstance(data["payments"], list) or not 1 <= len(data["payments"]) <= 8:
        raise ValueError("Pagos inválidos")
    payments = []
    for row in data["payments"]:
        if not isinstance(row, dict):
            raise ValueError("Pago inválido")
        method = Payment.Method(row["method"])
        amount = money(row["amount"])
        reference = string(row.get("reference", ""), 80)
        if amount <= ZERO or (method != Payment.Method.CASH and not reference):
            raise ValueError("Pago inválido")
        payments.append((method, amount, reference))
    return quantities, payments


@endpoint("GET", "POST")
def sales(request):
    if request.method == "GET":
        sales_query = sales_visible_to(request.user)
        if sales_query is None:
            return error("No tienes permiso de ventas.", 403)
        rows = sales_query.order_by("-id").values("id", "created_at", "total")[:100]
        return JsonResponse({"sales": list(rows)})
    if not request.user.has_perm("pos.add_sale"):
        return error("No tienes permiso de caja.", 403)
    data = body(request)
    reference = UUID(str(data["reference"]))
    quantities, payments = checkout_data(data)
    signature = json.dumps([sorted(quantities.items()), payments], default=str)
    fingerprint = hashlib.sha256(signature.encode()).hexdigest()
    with transaction.atomic():
        User.objects.select_for_update().get(pk=request.user.pk)
        existing = Sale.objects.filter(reference=reference, shift__cashier=request.user).first()
        if existing:
            if existing.fingerprint != fingerprint:
                return error("Esta solicitud ya se usó con otros datos.", 409)
            return JsonResponse({"sale": sale_data(existing)})
        current = Shift.objects.select_for_update().filter(
            cashier=request.user, closed_at__isnull=True,
        ).first()
        if current is None:
            return error("Abre un turno antes de cobrar.", 409)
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
            net = product.price * quantity
            line_tax = (net * product.tax_rate / 100).quantize(CENT, rounding=ROUND_HALF_UP)
            subtotal += net
            tax += line_tax
            lines.append(SaleLine(
                product=product, name=product.name, quantity=quantity, unit_price=product.price,
                tax=line_tax,
            ))
            product.stock -= quantity
        total = money(subtotal + tax)
        if sum(amount for _, amount, _ in payments) != total:
            return error(f"Los pagos deben sumar RD$ {total}.")
        try:
            with transaction.atomic():
                sale = Sale.objects.create(
                    shift=current, reference=reference, fingerprint=fingerprint,
                    subtotal=subtotal, tax=tax, total=total,
                )
        except IntegrityError:
            return error("La referencia de esta operación ya está en uso.", 409)
        for line in lines:
            line.sale = sale
        SaleLine.objects.bulk_create(lines)
        Product.objects.bulk_update(available, ["stock"])
        Payment.objects.bulk_create([
            Payment(sale=sale, method=method, amount=amount, reference=payment_reference,
                    pending=method in {Payment.Method.DEPOSIT, Payment.Method.TRANSFER})
            for method, amount, payment_reference in payments
        ])
        return JsonResponse({"sale": sale_data(sale)}, status=201)

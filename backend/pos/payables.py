from datetime import date
from uuid import UUID

from django.core.paginator import InvalidPage, Paginator
from django.db import IntegrityError, transaction
from django.db.models import BigIntegerField, F, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce
from django.http import JsonResponse
from django.utils import timezone

from .aging import aging_ranges, aging_report
from .audit import record_audit
from .ledger import format_cents, sum_cents
from .models import AuditEvent, Payment, PurchaseOrder, PurchaseReturn, SupplierCreditNote, SupplierPayable, SupplierPayablePayment
from .purchasing import invoice_reference
from .views import body, endpoint, error, money, object_id, string


def payable_rows():
    payments = SupplierPayablePayment.objects.filter(payable_id=OuterRef("pk")).order_by().values("payable_id")
    credits = SupplierCreditNote.objects.filter(purchase_return__order_id=OuterRef("order_id")).order_by().values(
        "purchase_return__order_id",
    )
    return SupplierPayable.objects.select_related("order").annotate(
        paid_cents=Coalesce(Subquery(payments.annotate(total=Sum("amount_cents")).values("total")), Value(0), output_field=BigIntegerField()),
        credited_cents=Coalesce(Subquery(credits.annotate(total=Sum("amount_cents")).values("total")), Value(0), output_field=BigIntegerField()),
    ).annotate(balance=F("amount_cents") - F("paid_cents") - F("credited_cents"))


def payable_summary(payable, today):
    balance = payable.balance
    return {
        "id": payable.pk, "order_id": payable.order_id, "supplier_name": payable.order.supplier_name,
        "invoice": payable.order.supplier_invoice_number, "due_on": payable.due_on,
        "amount": format_cents(payable.amount_cents), "paid": format_cents(payable.paid_cents),
        "credited": format_cents(payable.credited_cents),
        "balance": format_cents(balance),
        "status": "settled" if balance == 0 else "overdue" if payable.due_on < today else "pending",
    }


def search_orders(search, prefix=""):
    if "\x00" in search:
        raise ValueError("Búsqueda inválida.")
    match = Q(**{prefix + "supplier_name__icontains": search}) | Q(**{prefix + "supplier_invoice_number__icontains": search})
    number = search.removeprefix("#")
    if number.isascii() and number.isdecimal() and len(number) <= 19 and int(number) <= 2**63 - 1:
        match |= Q(**{prefix + "pk": int(number)})
    return match


@endpoint("GET")
def eligible_orders(request):
    if not request.user.has_perms(("pos.view_supplierpayable", "pos.add_supplierpayable")):
        return error("No tienes permiso para registrar cuentas por pagar.", 403)
    search = string(request.GET.get("q", ""), 140)
    rows = PurchaseOrder.objects.filter(payable__isnull=True).exclude(supplier_invoice_number="")
    if search:
        rows = rows.filter(search_orders(search))
    return JsonResponse({"orders": list(rows.order_by("-pk").values("id", "supplier_name", "supplier_invoice_number")[:30])})


@endpoint("GET", "POST")
def payables(request):
    if not request.user.has_perm("pos.view_supplierpayable"):
        return error("No tienes permiso para consultar cuentas por pagar.", 403)
    if request.method == "POST":
        return create_payable(request)

    today = timezone.localdate()
    status = request.GET.get("status", "all")
    search = string(request.GET.get("q", ""), 140)
    rows = payable_rows().order_by("due_on", "pk")
    if search:
        rows = rows.filter(search_orders(search, "order__"))
    searched = rows
    ranges = aging_ranges(today)
    if status == "settled":
        rows = rows.filter(balance=0)
    elif status == "overdue":
        rows = rows.filter(balance__gt=0, due_on__lt=today)
    elif status == "pending":
        rows = rows.filter(balance__gt=0, due_on__gte=today)
    elif status in ranges:
        rows = rows.filter(ranges[status], balance__gt=0)
    elif status != "all":
        return error("Selecciona un estado válido.")
    try:
        page = Paginator(rows, 25).page(request.GET.get("page", 1))
    except InvalidPage:
        return error("La página solicitada no es válida.")
    return JsonResponse({"payables": [payable_summary(row, today) for row in page],
                         "has_next": page.has_next(), "today": today, "aging": aging_report(searched, ranges)})


def create_payable(request):
    if not request.user.has_perm("pos.add_supplierpayable"):
        return error("No tienes permiso para registrar cuentas por pagar.", 403)
    data = body(request)
    order_id = object_id(data["order_id"])
    due_on = date.fromisoformat(data["due_on"])
    cents = int(money(data["amount"]) * 100)
    if cents <= 0:
        return error("El importe de la factura debe ser mayor que cero.")
    with transaction.atomic():
        order = PurchaseOrder.objects.select_for_update().filter(pk=order_id).first()
        if order is None or not order.supplier_invoice_number:
            return error("Selecciona una orden con una factura de proveedor asociada.", 409)
        payable = SupplierPayable.objects.filter(order=order).first()
        if payable:
            if (payable.amount_cents, payable.due_on) == (cents, due_on):
                return JsonResponse({"id": payable.pk})
            return error("La orden ya tiene una cuenta por pagar.", 409)
        payable = SupplierPayable.objects.create(order=order, amount_cents=cents, due_on=due_on, created_by=request.user)
        record_audit(AuditEvent.Action.PAYABLE_CREATED, request.user, payable.pk, f"Factura {order.supplier_invoice_number}",
                     f"Orden #{order.pk} · RD$ {format_cents(cents)}")
    return JsonResponse({"id": payable.pk}, status=201)


@endpoint("GET", "POST")
def payable_detail(request, payable_id):
    if not request.user.has_perm("pos.view_supplierpayable"):
        return error("No tienes permiso para consultar cuentas por pagar.", 403)
    if request.method == "POST":
        return pay_supplier(request, payable_id)
    payable = payable_rows().filter(pk=payable_id).first()
    if payable is None:
        return error("No encontramos la cuenta por pagar.", 404)
    payments = list(payable.payments.order_by("-paid_on", "-id").values(
        "id", "amount_cents", "method", "reference", "paid_on", recorded_by_name=F("recorded_by__username"),
    ))
    for payment in payments:
        payment["amount"] = format_cents(payment.pop("amount_cents"))
    returns = list(payable.order.supplier_returns.filter(credit_note__isnull=True).order_by("-id").values(
        "id", "reason", "created_at",
    )) if payable.balance > 0 and request.user.has_perm("pos.add_suppliercreditnote") else []
    credits = list(SupplierCreditNote.objects.filter(purchase_return__order_id=payable.order_id)
                   .order_by("-id").values("id", "purchase_return_id", "amount_cents", "reference", "created_at"))
    for credit in credits:
        credit["amount"] = format_cents(credit.pop("amount_cents"))
    return JsonResponse({"payable": {**payable_summary(payable, timezone.localdate()),
                                     "payments": payments, "credits": credits, "creditable_returns": returns}})


def outstanding_cents(payable):
    credits = SupplierCreditNote.objects.filter(purchase_return__order_id=payable.order_id)
    return payable.amount_cents - sum_cents(payable.payments) - sum_cents(credits)


def pay_supplier(request, payable_id):
    if not request.user.has_perm("pos.add_supplierpayablepayment"):
        return error("No tienes permiso para registrar abonos.", 403)
    data = body(request)
    request_id = UUID(str(data["request_id"]))
    cents = int(money(data["amount"]) * 100)
    method = Payment.Method(data["method"])
    reference = string(data.get("reference", ""), 80)
    paid_on = date.fromisoformat(data["paid_on"])
    if cents <= 0 or paid_on > timezone.localdate() or "\x00" in reference or (method != Payment.Method.CASH and not reference):
        return error("Revisa la fecha, el importe y la referencia del abono.")
    with transaction.atomic():
        payable = SupplierPayable.objects.select_for_update().filter(pk=payable_id).first()
        if payable is None:
            return error("No encontramos la cuenta por pagar.", 404)
        existing = payable.payments.filter(request_id=request_id).first()
        if existing:
            if (existing.amount_cents, existing.method, existing.reference, existing.paid_on) == (cents, method, reference, paid_on):
                return JsonResponse({"id": existing.pk})
            return error("Esta solicitud ya se usó para otro abono.", 409)
        if cents > outstanding_cents(payable):
            return error("El abono supera el saldo pendiente.", 409)
        payment = payable.payments.create(request_id=request_id, amount_cents=cents, method=method,
                                          reference=reference, paid_on=paid_on, recorded_by=request.user)
        record_audit(AuditEvent.Action.PAYABLE_PAYMENT, request.user, payable.pk,
                     f"Factura {payable.order.supplier_invoice_number}", f"Abono #{payment.pk} · RD$ {format_cents(cents)}")
    return JsonResponse({"id": payment.pk}, status=201)


@endpoint("POST")
def apply_credit(request, payable_id):
    if not request.user.has_perms(("pos.view_supplierpayable", "pos.add_suppliercreditnote")):
        return error("No tienes permiso para aplicar notas de crédito de proveedores.", 403)
    data = body(request)
    return_id = object_id(data["return_id"])
    reference = invoice_reference(data["reference"])
    cents = int(money(data["amount"]) * 100)
    if cents <= 0 or not reference:
        return error("Indica el importe y el número de la nota de crédito.")
    with transaction.atomic():
        payable = SupplierPayable.objects.select_for_update().filter(pk=payable_id).first()
        if payable is None:
            return error("No encontramos la cuenta por pagar.", 404)
        purchase_return = PurchaseReturn.objects.filter(pk=return_id, order_id=payable.order_id).first()
        if purchase_return is None:
            return error("Selecciona una devolución de la misma orden.", 409)
        previous = getattr(purchase_return, "credit_note", None)
        if previous:
            if (previous.amount_cents, previous.reference) == (cents, reference):
                return JsonResponse({"id": previous.pk})
            return error("Esta devolución ya tiene una nota de crédito.", 409)
        if cents > outstanding_cents(payable):
            return error("La nota de crédito supera el saldo por pagar. Revisa el ajuste con el proveedor.", 409)
        try:
            with transaction.atomic():
                credit = SupplierCreditNote.objects.create(
                    purchase_return=purchase_return, supplier_id=payable.order.supplier_id,
                    reference=reference, amount_cents=cents, recorded_by=request.user,
                )
        except IntegrityError:
            return error("Ese número de nota de crédito ya está en uso para este proveedor.", 409)
        record_audit(AuditEvent.Action.SUPPLIER_CREDIT, request.user, payable.pk, f"Orden #{payable.order_id}",
                     f"Nota #{credit.pk} · Devolución #{return_id} · RD$ {format_cents(cents)}")
    return JsonResponse({"id": credit.pk}, status=201)

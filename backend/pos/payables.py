from datetime import date
from decimal import Decimal
from uuid import UUID

from django.core.paginator import InvalidPage, Paginator
from django.db import transaction
from django.db.models import F, Q, Sum
from django.http import JsonResponse
from django.utils import timezone

from .audit import record_audit
from .models import AuditEvent, Payment, PurchaseOrder, SupplierPayable
from .views import body, endpoint, error, money, object_id, string


def format_cents(value):
    return f"{Decimal(value) / 100:.2f}"


def payable_summary(payable, paid_cents, today):
    balance = payable.amount_cents - paid_cents
    return {
        "id": payable.pk, "order_id": payable.order_id, "supplier_name": payable.order.supplier_name,
        "invoice": payable.order.supplier_invoice_number, "due_on": payable.due_on,
        "amount": format_cents(payable.amount_cents), "paid": format_cents(paid_cents),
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
    rows = SupplierPayable.objects.select_related("order").annotate(
        paid_cents=Sum("payments__amount_cents", default=0),
    ).order_by("due_on", "pk")
    if search:
        rows = rows.filter(search_orders(search, "order__"))
    if status == "settled":
        rows = rows.filter(paid_cents=F("amount_cents"))
    elif status == "overdue":
        rows = rows.filter(paid_cents__lt=F("amount_cents"), due_on__lt=today)
    elif status == "pending":
        rows = rows.filter(paid_cents__lt=F("amount_cents"), due_on__gte=today)
    elif status != "all":
        return error("Selecciona un estado válido.")
    try:
        page = Paginator(rows, 25).page(request.GET.get("page", 1))
    except InvalidPage:
        return error("La página solicitada no es válida.")
    return JsonResponse({"payables": [payable_summary(row, row.paid_cents, today) for row in page],
                         "has_next": page.has_next(), "today": today})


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
    payable = SupplierPayable.objects.select_related("order").filter(pk=payable_id).first()
    if payable is None:
        return error("No encontramos la cuenta por pagar.", 404)
    payments = list(payable.payments.order_by("-paid_on", "-id").values(
        "id", "amount_cents", "method", "reference", "paid_on", recorded_by_name=F("recorded_by__username"),
    ))
    summary = payable_summary(payable, sum(payment["amount_cents"] for payment in payments), timezone.localdate())
    for payment in payments:
        payment["amount"] = format_cents(payment.pop("amount_cents"))
    return JsonResponse({"payable": {**summary, "payments": payments}})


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
        paid = payable.payments.aggregate(total=Sum("amount_cents", default=0))["total"]
        if paid + cents > payable.amount_cents:
            return error("El abono supera el saldo pendiente.", 409)
        payment = payable.payments.create(request_id=request_id, amount_cents=cents, method=method,
                                          reference=reference, paid_on=paid_on, recorded_by=request.user)
        record_audit(AuditEvent.Action.PAYABLE_PAYMENT, request.user, payable.pk,
                     f"Factura {payable.order.supplier_invoice_number}", f"Abono #{payment.pk} · RD$ {format_cents(cents)}")
    return JsonResponse({"id": payment.pk}, status=201)

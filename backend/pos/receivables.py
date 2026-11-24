from datetime import date
from uuid import UUID

from django.contrib.auth.models import User
from django.core.paginator import InvalidPage, Paginator
from django.db import transaction
from django.db.models import BigIntegerField, F, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce
from django.http import JsonResponse
from django.utils import timezone

from .aging import aging_ranges, aging_report
from .audit import record_audit
from .ledger import format_cents, receivable_balance
from .models import AuditEvent, CustomerCollectionRefund, CustomerReceivable, CustomerReceivablePayment, Payment, SaleReturn, Shift
from .views import body, endpoint, error, money, string


def account_rows():
    payments = CustomerReceivablePayment.objects.filter(receivable_id=OuterRef("pk")).order_by().values("receivable_id")
    returns = SaleReturn.objects.filter(sale_id=OuterRef("sale_id")).order_by().values("sale_id")
    refunds = CustomerCollectionRefund.objects.filter(payment__receivable_id=OuterRef("pk")).order_by().values("payment__receivable_id")
    return CustomerReceivable.objects.select_related("sale").annotate(
        paid=Coalesce(Subquery(payments.annotate(total=Sum("amount_cents")).values("total")), Value(0), output_field=BigIntegerField()),
        credited=Coalesce(Subquery(returns.annotate(total=Sum("credit_cents")).values("total")), Value(0), output_field=BigIntegerField()),
        refunded=Coalesce(Subquery(refunds.annotate(total=Sum("amount_cents")).values("total")), Value(0), output_field=BigIntegerField()),
    ).annotate(balance=F("amount_cents") - F("paid") + F("refunded") - F("credited"))


def summary(row, today):
    return {
        "id": row.pk, "sale_id": row.sale_id, "customer": row.sale.customer_name, "due_on": row.due_on,
        "amount": format_cents(row.amount_cents), "paid": format_cents(row.paid),
        "credited": format_cents(row.credited), "refunded": format_cents(row.refunded),
        "credit_reduction": format_cents(row.credited - row.refunded), "balance": format_cents(row.balance),
        "status": "settled" if row.balance == 0 else "overdue" if row.due_on < today else "pending",
    }


@endpoint("GET")
def accounts(request):
    if not request.user.has_perm("pos.view_customerreceivable"):
        return error("No tienes permiso para consultar cuentas por cobrar.", 403)
    today = timezone.localdate()
    rows = account_rows().order_by("due_on", "pk")
    search = string(request.GET.get("q", ""), 140)
    if "\x00" in search:
        return error("Búsqueda inválida.")
    if search:
        match = Q(sale__customer_name__icontains=search)
        number = search.removeprefix("#")
        if number.isascii() and number.isdecimal() and len(number) <= 19 and int(number) <= 2**63 - 1:
            match |= Q(sale_id=int(number))
        rows = rows.filter(match)
    searched = rows
    ranges = aging_ranges(today)
    status = request.GET.get("status", "all")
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
    return JsonResponse({"accounts": [summary(row, today) for row in page], "has_next": page.has_next(),
                         "today": today, "aging": aging_report(searched, ranges)})


@endpoint("GET", "POST")
def account_detail(request, account_id):
    if not request.user.has_perm("pos.view_customerreceivable"):
        return error("No tienes permiso para consultar cuentas por cobrar.", 403)
    if request.method == "POST":
        return collect(request, account_id)
    account = account_rows().filter(pk=account_id).first()
    if account is None:
        return error("No encontramos la cuenta por cobrar.", 404)
    payments = list(account.payments.annotate(refunded_cents=Sum("refunds__amount_cents", default=0))
                    .order_by("-paid_on", "-id").values(
                        "id", "amount_cents", "method", "reference", "paid_on", "shift_id", "refunded_cents",
                        operator=F("recorded_by__username"),
                    ))
    for payment in payments:
        payment["amount"] = format_cents(payment.pop("amount_cents"))
        payment["refunded"] = format_cents(payment.pop("refunded_cents"))
    return JsonResponse({"account": {**summary(account, timezone.localdate()), "payments": payments}})


def collect(request, account_id):
    if not request.user.has_perm("pos.add_customerreceivablepayment"):
        return error("No tienes permiso para registrar cobros de clientes.", 403)
    data = body(request)
    request_id = UUID(str(data["request_id"]))
    cents = int(money(data["amount"]) * 100)
    method = Payment.Method(data["method"])
    reference = string(data.get("reference", ""), 80)
    paid_on = date.fromisoformat(data["paid_on"])
    today = timezone.localdate()
    is_cash = method == Payment.Method.CASH
    if cents <= 0 or paid_on > today or "\x00" in reference or (not is_cash and not reference):
        return error("Revisa la fecha, el importe y la referencia del cobro.")
    with transaction.atomic():
        shift = None
        if is_cash:
            User.objects.select_for_update().get(pk=request.user.pk)
            shift = Shift.objects.select_for_update().filter(cashier=request.user, closed_at__isnull=True).first()
        account = CustomerReceivable.objects.select_for_update().filter(pk=account_id).first()
        if not account:
            return error("No encontramos la cuenta por cobrar.", 404)
        existing = account.payments.filter(request_id=request_id).first()
        if existing:
            if (existing.amount_cents, existing.method, existing.reference, existing.paid_on) == (cents, method, reference, paid_on):
                return JsonResponse({"id": existing.pk})
            return error("Esta solicitud ya se usó para otro cobro.", 409)
        if is_cash and (not request.user.has_perm("pos.add_sale") or shift is None or paid_on != today):
            return error("Para cobrar en efectivo, usa un turno abierto y la fecha de hoy.", 409)
        if paid_on < timezone.localtime(account.sale.created_at).date():
            return error("La fecha del cobro debe ser igual o posterior a la venta.")
        if cents > receivable_balance(account):
            return error("El cobro supera el saldo pendiente.", 409)
        payment = account.payments.create(request_id=request_id, amount_cents=cents, method=method, shift=shift,
                                          reference=reference, paid_on=paid_on, recorded_by=request.user)
        record_audit(AuditEvent.Action.RECEIVABLE_PAYMENT, request.user, account.sale_id, f"Venta #{account.sale_id}",
                     f"Abono #{payment.pk} · RD$ {format_cents(cents)}")
    return JsonResponse({"id": payment.pk}, status=201)

import csv
import unicodedata
from datetime import date, datetime, time, timedelta

from django.db import IntegrityError, transaction
from django.db.models import Case, Count, DecimalField, Exists, F, Q, Subquery, Sum, Value, When
from django.db.models.functions import Cast, TruncDate
from django.http import HttpResponse, JsonResponse
from django.utils import timezone

from .audit import record_audit
from .models import AuditEvent, CustomerCollectionRefund, Payment, PaymentReconciliation, ReturnPayment, Sale, SaleReturn, Shift
from .views import ZERO, body, endpoint, error, money, pending_payment_voids, string


BANK_METHODS = (Payment.Method.DEPOSIT, Payment.Method.TRANSFER)


def pending_bank_payments():
    return Payment.objects.filter(method__in=BANK_METHODS, pending=True).filter(~Exists(pending_payment_voids()))


@endpoint("GET")
def reconciliation_queue(request):
    if not request.user.has_perm("pos.view_paymentreconciliation"):
        return error("No tienes permiso para consultar la conciliación.", 403)
    status = request.GET.get("status", "pending")
    if status not in ("pending", "confirmed", "voided"):
        return error("Selecciona un estado de conciliación válido.")
    search = string(request.GET.get("q", ""), 80)
    payments = Payment.objects.filter(method__in=BANK_METHODS)
    if status == "pending":
        payments = pending_bank_payments()
    elif status == "voided":
        payments = payments.filter(Exists(pending_payment_voids()))
    else:
        payments = payments.filter(reconciliation__isnull=False)
    if search:
        match = Q(reference__icontains=search) | Q(reconciliation__bank_reference__icontains=search)
        sale_number = search.removeprefix("#")
        if sale_number.isascii() and sale_number.isdecimal() and len(sale_number) <= 19:
            match |= Q(sale_id=int(sale_number))
        payments = payments.filter(match)
    rows = payments.order_by("-id").values(
        "id", "sale_id", "method", "amount", "reference",
        sold_at=F("sale__created_at"), customer_name=F("sale__customer_name"),
        bank_account=F("reconciliation__bank_account"), bank_reference=F("reconciliation__bank_reference"),
        confirmed_at=F("reconciliation__confirmed_at"),
        confirmed_by=F("reconciliation__confirmed_by__username"),
        voided_return=Subquery(pending_payment_voids().values("sale_return_id")[:1]),
    )[:100]
    return JsonResponse({"payments": list(rows)})


@endpoint("POST")
def confirm_payment(request, payment_id):
    if not request.user.has_perms(("pos.view_paymentreconciliation", "pos.add_paymentreconciliation")):
        return error("No tienes permiso para confirmar pagos.", 403)
    data = body(request)
    verified_amount = money(data["amount"])
    account = string(data["bank_account"], 100)
    reference = string(data["bank_reference"], 80)
    account = string(" ".join(unicodedata.normalize("NFKC", account).casefold().split()), 100)
    reference = string("".join(unicodedata.normalize("NFKC", reference).upper().split()), 80)
    if not account or not reference:
        return error("Completa la cuenta de destino y la referencia del banco.")
    with transaction.atomic():
        shift_id = Payment.objects.filter(pk=payment_id, method__in=BANK_METHODS).values_list(
            "sale__shift_id", flat=True,
        ).first()
        if shift_id is None:
            return error("No encontramos un depósito o transferencia con ese número.", 404)
        # A shift close uses the same lock, so the report records which operation happened first.
        Shift.objects.select_for_update().get(pk=shift_id)
        payment = Payment.objects.select_for_update().get(pk=payment_id)
        if ReturnPayment.objects.filter(original=payment, voided=True).exists():
            return error("El pago fue anulado y ya no se puede conciliar.", 409)
        if payment.amount != verified_amount:
            return error("El monto del banco debe coincidir con el pago registrado.", 409)
        existing = PaymentReconciliation.objects.filter(payment=payment).first()
        if existing:
            if (existing.bank_account, existing.bank_reference) == (account, reference):
                return JsonResponse({"id": existing.id})
            return error("Este pago ya tiene una conciliación.", 409)
        if not payment.pending:
            return error("Este pago ya está confirmado.", 409)
        try:
            with transaction.atomic():
                record = PaymentReconciliation.objects.create(
                    payment=payment, confirmed_by=request.user,
                    bank_account=account, bank_reference=reference,
                )
        except IntegrityError:
            return error("Esta referencia ya se usó para un pago de la misma cuenta.", 409)
        payment.pending = False
        payment.save(update_fields=["pending"])
        record_audit(AuditEvent.Action.PAYMENT_RECONCILED, request.user, payment.sale_id,
                     f"Venta #{payment.sale_id}", f"Conciliación #{record.pk} · RD$ {payment.amount:.2f}")
        return JsonResponse({"id": record.id}, status=201)


def report_rows(start, end):
    local_zone = timezone.get_default_timezone()
    window = (
        datetime.combine(start, time.min, local_zone),
        datetime.combine(end + timedelta(days=1), time.min, local_zone),
    )
    columns = ("date", "kind", "pay_method", "pay_pending", "entries", "net", "itbis", "amount")
    sales = Sale.objects.filter(created_at__gte=window[0], created_at__lt=window[1]).annotate(
        date=TruncDate("created_at", tzinfo=local_zone),
        kind=Case(When(receivable__isnull=False, then=Value("credit")), default=Value("sale")),
        pay_method=Value(""), pay_pending=Value(False),
    ).values("date", "kind", "pay_method", "pay_pending").annotate(
        entries=Count("id"), net=Sum("subtotal"), itbis=Sum("tax"), amount=Sum("total"),
    ).values_list(*columns)
    returns = SaleReturn.objects.filter(created_at__gte=window[0], created_at__lt=window[1]).annotate(
        date=TruncDate("created_at", tzinfo=local_zone),
        kind=Value("return"), pay_method=Value(""), pay_pending=Value(False),
    ).values("date", "kind", "pay_method", "pay_pending").annotate(
        entries=Count("id"), net=Sum("subtotal"), itbis=Sum("tax"), amount=Sum("total"),
    ).values_list(*columns)
    zero_money = Value(ZERO, output_field=DecimalField())
    payments = Payment.objects.filter(
        sale__created_at__gte=window[0], sale__created_at__lt=window[1],
    ).filter(~Exists(pending_payment_voids())).annotate(
        date=TruncDate("sale__created_at", tzinfo=local_zone),
        kind=Value("payment"), pay_method=F("method"), pay_pending=F("pending"),
    ).values("date", "kind", "pay_method", "pay_pending").annotate(
        entries=Value(0), net=zero_money, itbis=zero_money, amount=Sum("amount"),
    ).values_list(*columns)
    refunds = ReturnPayment.objects.filter(
        sale_return__created_at__gte=window[0], sale_return__created_at__lt=window[1],
    ).annotate(
        date=TruncDate("sale_return__created_at", tzinfo=local_zone),
        kind=Value("refund"), pay_method=F("original__method"), pay_pending=F("voided"),
    ).values("date", "kind", "pay_method", "pay_pending").annotate(
        entries=Value(0), net=zero_money, itbis=zero_money, amount=Sum("amount"),
    ).values_list(*columns)
    collection_refunds = CustomerCollectionRefund.objects.filter(
        sale_return__created_at__gte=window[0], sale_return__created_at__lt=window[1],
    ).annotate(
        date=TruncDate("sale_return__created_at", tzinfo=local_zone),
        kind=Value("collection_refund"), pay_method=F("payment__method"), pay_pending=Value(False),
    ).values("date", "kind", "pay_method", "pay_pending").annotate(
        entries=Value(0), net=zero_money, itbis=zero_money,
        amount=Cast(Sum("amount_cents"), DecimalField(max_digits=19, decimal_places=0)),
    ).values_list(*columns)

    daily = {}
    methods = {
        method: {"method": method, "confirmed": ZERO, "pending": ZERO, "refunded": ZERO, "voided": ZERO}
        for method in Payment.Method.values
    }
    # Read both sets of totals in one database statement for a shared snapshot.
    for day, kind, method, pending, count, net, tax, amount in sales.union(
        payments, returns, refunds, collection_refunds, all=True,
    ):
        row = daily.setdefault(day, {
            "date": day, "count": 0, "subtotal": ZERO, "tax": ZERO, "total": ZERO,
            "confirmed": ZERO, "pending": ZERO, "refunded": ZERO, "voided": ZERO, "refunded_tax": ZERO,
            "returned_total": ZERO, "credit_sales": ZERO,
            "return_count": 0,
        })
        if kind in ("sale", "credit"):
            row["count"] += count
            row["subtotal"] += net
            row["tax"] += tax
            row["total"] += amount
            if kind == "credit":
                row["credit_sales"] += amount
        elif kind == "return":
            row.update(return_count=count, returned_total=amount, refunded_tax=tax)
        elif kind in ("refund", "collection_refund"):
            if kind == "collection_refund":
                amount /= 100
            key = "voided" if pending else "refunded"
            row[key] += amount
            methods[method][key] += amount
        else:
            key = "pending" if pending else "confirmed"
            row[key] += amount
            methods[method][key] += amount
    for row in daily.values():
        row["net_sales"] = row["total"] - row["returned_total"]
    return [daily[day] for day in sorted(daily)], list(methods.values())


@endpoint("GET")
def sales_report(request):
    if not request.user.has_perm("pos.view_sale"):
        return error("No tienes permiso para consultar los reportes de ventas.", 403)
    today = timezone.localdate()
    try:
        start = date.fromisoformat(request.GET.get("start", (today - timedelta(days=6)).isoformat()))
        end = date.fromisoformat(request.GET.get("end", today.isoformat()))
    except ValueError:
        return error("Selecciona fechas válidas para el reporte.")
    if not start <= end <= today or (end - start).days > 365:
        return error("Selecciona un rango de hasta 366 días que termine a más tardar hoy.")
    days, methods = report_rows(start, end)
    if request.GET.get("format") == "csv":
        response = HttpResponse(content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = f'attachment; filename="novaerp-ventas-{start}-{end}.csv"'
        response.write("\ufeff")
        writer = csv.writer(response)
        writer.writerow((
            "Fecha", "Ventas", "Subtotal", "ITBIS", "Total", "Confirmado", "Pendiente",
            "Reembolsado", "ITBIS reversado", "Ventas netas", "Anulado sin reembolso", "Ventas a crédito",
        ))
        for day in days:
            writer.writerow([
                day["date"], day["count"],
                *(f"{day[key]:.2f}" for key in (
                    "subtotal", "tax", "total", "confirmed", "pending", "refunded", "refunded_tax", "net_sales", "voided", "credit_sales",
                )),
            ])
        return response
    return JsonResponse({
        "start": start, "end": end, "days": days, "methods": methods,
        "totals": {
            "count": sum(day["count"] for day in days),
            "return_count": sum(day["return_count"] for day in days),
            **{key: sum((day[key] for day in days), ZERO) for key in (
                "subtotal", "tax", "total", "confirmed", "pending", "refunded", "refunded_tax", "net_sales", "voided", "credit_sales",
            )},
        },
    })

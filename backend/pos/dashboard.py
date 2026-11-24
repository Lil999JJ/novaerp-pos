from datetime import timedelta

from django.db.models import Count, Q, Sum
from django.http import JsonResponse
from django.utils import timezone

from .finance import pending_bank_payments, report_rows
from .inventory import DEFAULT_LOW_STOCK
from .ledger import format_cents
from .models import Product, PurchaseOrder, Shift
from .payables import payable_rows
from .receivables import account_rows
from .views import ZERO, endpoint, shift_data


def sales_summary(today):
    dates = [today - timedelta(days=offset) for offset in range(6, -1, -1)]
    rows, _ = report_rows(dates[0], today)
    by_day = {row["date"]: row for row in rows}
    latest = by_day.get(today, {})
    return {
        "net": latest.get("net_sales", ZERO),
        "count": latest.get("count", 0),
        "week": [{"date": day, "net": by_day.get(day, {}).get("net_sales", ZERO)} for day in dates],
    }


def balance_summary(rows, today):
    late = Q(due_on__lt=today)
    amounts = rows.filter(balance__gt=0).aggregate(
        balance_total=Sum("balance", default=0),
        overdue=Sum("balance", filter=late, default=0),
        overdue_count=Count("pk", filter=late),
    )
    return {
        "balance": format_cents(amounts["balance_total"]),
        "overdue": format_cents(amounts["overdue"]),
        "overdue_count": amounts["overdue_count"],
    }


@endpoint("GET")
def dashboard(request):
    user = request.user
    today = timezone.localdate()
    data = {"today": today, "updated_at": timezone.now()}
    if user.has_perm("pos.view_sale"):
        data["sales"] = sales_summary(today)
    if user.has_perm("pos.add_sale"):
        current = Shift.objects.filter(cashier=user, closed_at__isnull=True).first()
        shift = shift_data(current) if current else None
        data["cash"] = {key: shift[key] for key in ("id", "opened_at", "expected_cash", "sale_count")} if shift else None
    if user.has_perm("pos.view_stockmovement"):
        active = Product.objects.filter(active=True)
        data["inventory"] = {
            **active.aggregate(
                out=Count("pk", filter=Q(stock=0)),
                low=Count("pk", filter=Q(stock__gt=0, stock__lte=DEFAULT_LOW_STOCK)),
            ),
            "threshold": DEFAULT_LOW_STOCK,
            "attention": list(active.filter(stock__lte=DEFAULT_LOW_STOCK).order_by("stock", "name", "pk")
                              .values("id", "name", "sku", "stock")[:4]),
        }
    if user.has_perm("pos.view_purchaseorder"):
        data["purchases"] = PurchaseOrder.objects.filter(
            status__in=(PurchaseOrder.Status.OPEN, PurchaseOrder.Status.PARTIAL),
        ).count()
    if user.has_perm("pos.view_paymentreconciliation"):
        data["reconciliation"] = pending_bank_payments().aggregate(
            count=Count("pk"), amount=Sum("amount", default=ZERO),
        )
    if user.has_perm("pos.view_supplierpayable"):
        data["payables"] = balance_summary(payable_rows(), today)
    if user.has_perm("pos.view_customerreceivable"):
        data["receivables"] = balance_summary(account_rows(), today)
    return JsonResponse(data)

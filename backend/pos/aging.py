from datetime import timedelta

from django.db.models import Count, Q, Sum

from .ledger import format_cents


def aging_ranges(today):
    return {
        "current": Q(due_on__gte=today),
        "1_30": Q(due_on__range=(today - timedelta(days=30), today - timedelta(days=1))),
        "31_60": Q(due_on__range=(today - timedelta(days=60), today - timedelta(days=31))),
        "61_90": Q(due_on__range=(today - timedelta(days=90), today - timedelta(days=61))),
        "over_90": Q(due_on__lt=today - timedelta(days=90)),
    }


def aging_report(rows, ranges):
    aggregates = {}
    for key, condition in ranges.items():
        aggregates[f"balance_{key}"] = Sum("balance", filter=condition, default=0)
        aggregates[f"count_{key}"] = Count("pk", filter=condition)
    totals = rows.filter(balance__gt=0).aggregate(**aggregates)
    return {
        "buckets": {key: {"balance": format_cents(totals[f"balance_{key}"]), "count": totals[f"count_{key}"]}
                    for key in ranges},
        "total": format_cents(sum(totals[f"balance_{key}"] for key in ranges)),
    }

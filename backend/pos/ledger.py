from decimal import Decimal

from django.db.models import Sum


def format_cents(value):
    return f"{Decimal(value) / 100:.2f}"


def sum_cents(query, field="amount_cents"):
    return query.aggregate(total=Sum(field, default=0))["total"]


def receivable_balance(account):
    return account.amount_cents - sum_cents(account.payments) - sum_cents(account.sale.returns, "credit_cents")

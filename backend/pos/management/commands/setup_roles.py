from django.contrib.auth.models import Group, Permission
from django.core.management.base import BaseCommand
from django.db import transaction


class Command(BaseCommand):
    help = "Crea los perfiles de operación iniciales."

    @transaction.atomic
    def handle(self, *args, **options):
        purchasing = ["view_purchaseorder", "view_stockmovement"]
        purchasing_write = ["view_supplier", "add_purchaseorder", "add_supplier", "change_supplier"]
        finance = ["view_sale", "view_paymentreconciliation"]
        roles = {
            "Caja": ["add_sale", "view_customer", "add_customer", "view_quote", "add_quote"],
            "Inventario": ["add_product", "change_product", "add_purchasereceipt", "view_stockcount", "add_stockcount", *purchasing],
            "Compras": [*purchasing, *purchasing_write],
            "Finanzas": [*finance, "add_paymentreconciliation"],
            "Supervisión": [
                "add_sale", "add_product", "change_product", "view_sale", "view_customer", "add_customer",
                "change_customer", "view_quote", "add_quote", "add_purchasereceipt",
                "view_paymentreconciliation", "view_stockcount", "add_stockcount", "change_stockcount",
                "add_salereturn", "view_shift",
                *purchasing, *purchasing_write,
            ],
            "Auditoría": [*finance, "view_quote", "view_stockcount", *purchasing],
        }
        for name, permissions in roles.items():
            group, _ = Group.objects.get_or_create(name=name)
            group.permissions.add(*Permission.objects.filter(
                content_type__app_label="pos", codename__in=permissions,
            ))
        self.stdout.write(self.style.SUCCESS("Perfiles disponibles."))

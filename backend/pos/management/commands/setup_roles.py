from django.contrib.auth.models import Group, Permission
from django.core.management.base import BaseCommand
from django.db import transaction


class Command(BaseCommand):
    help = "Crea los perfiles de operación iniciales."

    @transaction.atomic
    def handle(self, *args, **options):
        roles = {
            "Caja": ["add_sale"],
            "Inventario": ["add_product"],
            "Supervisión": ["add_sale", "add_product", "view_sale"],
            "Auditoría": ["view_sale"],
        }
        for name, permissions in roles.items():
            group, _ = Group.objects.get_or_create(name=name)
            group.permissions.add(*Permission.objects.filter(
                content_type__app_label="pos", codename__in=permissions,
            ))
        self.stdout.write(self.style.SUCCESS("Perfiles disponibles."))

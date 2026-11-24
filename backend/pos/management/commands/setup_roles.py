from django.contrib.auth.models import Group, Permission
from django.core.management.base import BaseCommand
from django.db import transaction

from pos.roles import ROLE_PERMISSIONS


class Command(BaseCommand):
    help = "Crea los perfiles de operación iniciales."

    @transaction.atomic
    def handle(self, *args, **options):
        for name, permissions in ROLE_PERMISSIONS.items():
            group, _ = Group.objects.get_or_create(name=name)
            group.permissions.add(*Permission.objects.filter(
                content_type__app_label="pos", codename__in=permissions,
            ))
        self.stdout.write(self.style.SUCCESS("Perfiles disponibles."))

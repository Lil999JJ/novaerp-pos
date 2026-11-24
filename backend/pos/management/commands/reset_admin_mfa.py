from uuid import uuid4

from django.contrib.auth.models import User
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from pos.audit import record_audit
from pos.models import AdministratorMFA, AuditEvent, UserSessionVersion


class Command(BaseCommand):
    help = "Restablece el autenticador de una cuenta y revoca sus sesiones."

    def add_arguments(self, parser):
        parser.add_argument("username")
        parser.add_argument("--confirm", action="store_true")

    @transaction.atomic
    def handle(self, *args, **options):
        if not options["confirm"]:
            raise CommandError("Verifica la identidad y vuelve a correr el comando con --confirm.")
        user = User.objects.select_for_update().filter(username=options["username"]).first()
        if not user or not AdministratorMFA.objects.filter(user=user).delete()[0]:
            raise CommandError("La cuenta indicada no tiene un autenticador configurado.")
        UserSessionVersion.objects.update_or_create(user=user, defaults={"version": uuid4()})
        record_audit(AuditEvent.Action.MFA_RESET, None, user.pk, user.username)
        self.stdout.write(self.style.SUCCESS("Autenticador restablecido y sesiones revocadas."))

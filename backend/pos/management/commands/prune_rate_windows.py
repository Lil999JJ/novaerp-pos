from django.core.management.base import BaseCommand
from django.utils import timezone

from pos.models import RateWindow


class Command(BaseCommand):
    help = "Elimina los contadores vencidos de intentos."

    def handle(self, *args, **options):
        deleted, _ = RateWindow.objects.filter(expires_at__lte=timezone.now()).delete()
        self.stdout.write(f"Contadores vencidos eliminados: {deleted}")

from datetime import timedelta
from hashlib import sha256
from ipaddress import ip_address

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from django.utils.crypto import constant_time_compare

from .models import RateWindow


def client_address(request):
    relay = settings.NOVAERP_EDGE_SECRET
    if relay and constant_time_compare(request.headers.get("X-NovaERP-Proxy", ""), relay):
        try:
            return str(ip_address(request.headers.get("X-NovaERP-Client-IP", "")))
        except ValueError:
            pass
    return request.META.get("REMOTE_ADDR", "")


def allow(scope, identity, limit, seconds):
    key = sha256(f"{scope}:{identity}".encode()).hexdigest()
    with transaction.atomic():
        now = timezone.now()
        expiry = now + timedelta(seconds=seconds)
        window, created = RateWindow.objects.select_for_update().get_or_create(
            key=key, defaults={"expires_at": expiry},
        )
        if not created:
            if window.expires_at <= now:
                window.attempts = 1
                window.expires_at = expiry
            elif window.attempts >= limit:
                return False
            else:
                window.attempts += 1
            window.save(update_fields=["attempts", "expires_at"])
    return True


def reset(scope, identity):
    key = sha256(f"{scope}:{identity}".encode()).hexdigest()
    RateWindow.objects.filter(pk=key).delete()

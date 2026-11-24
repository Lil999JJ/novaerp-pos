from base64 import urlsafe_b64encode
from datetime import timedelta
from re import fullmatch
from secrets import token_hex

import pyotp
from cryptography.fernet import Fernet, InvalidToken
from django.conf import settings
from django.utils import timezone
from django.utils.crypto import constant_time_compare, salted_hmac


LOGIN_CHALLENGE = "novaerp_mfa_challenge"
ENROLLMENT = "novaerp_mfa_enrollment"
STAGE_LIFETIME = timedelta(minutes=5)


def now_seconds():
    return int(timezone.now().timestamp())


def pending_stage(request, key):
    stage = request.session.get(key)
    if stage and stage["expires"] > now_seconds():
        return stage
    request.session.pop(key, None)
    return None


def stage_expiry():
    return now_seconds() + int(STAGE_LIFETIME.total_seconds())


def requires_mfa(user):
    if user.is_superuser and settings.NOVAERP_REQUIRE_ADMIN_MFA:
        return True
    roles = settings.NOVAERP_REQUIRE_MFA_ROLES
    return "*" in roles or (bool(roles) and user.groups.filter(name__in=roles).exists())


def secret_cipher():
    key = settings.NOVAERP_MFA_KEY
    if not key and settings.DEBUG:
        key = urlsafe_b64encode(salted_hmac("novaerp.local-mfa", "", algorithm="sha256").digest())
    try:
        return Fernet(key)
    except (ValueError, UnicodeError) as exc:
        raise ValueError("Configura una clave de cifrado MFA válida en el servidor.") from exc


def read_secret(cipher, encrypted, user_id):
    try:
        owner, secret = cipher.decrypt(bytes(encrypted)).decode("ascii").split(":", 1)
    except (InvalidToken, UnicodeError, ValueError) as exc:
        raise ValueError("El servidor no pudo abrir la clave del autenticador.") from exc
    if owner != str(user_id):
        raise ValueError("El servidor no pudo abrir la clave del autenticador.")
    return secret


def matching_step(secret, code, last_step=-1):
    if not fullmatch(r"[0-9]{6}", code):
        return None
    totp = pyotp.TOTP(secret)
    step = now_seconds() // totp.interval
    for candidate in (step, step - 1, step + 1):
        if candidate > last_step and constant_time_compare(totp.at(candidate * totp.interval), code):
            return candidate
    return None


def backup_digest(user_id, code):
    return salted_hmac("novaerp.mfa-backup", f"{user_id}:{code}", algorithm="sha256").hexdigest()


def make_backup_codes(user_id):
    codes = [token_hex(12).upper() for _ in range(6)]
    formatted = ["-".join(code[i:i + 4] for i in range(0, len(code), 4)) for code in codes]
    return formatted, [backup_digest(user_id, code) for code in codes]

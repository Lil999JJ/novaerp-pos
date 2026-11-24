from datetime import timedelta
from re import fullmatch
from uuid import uuid4

import pyotp
from django.contrib.auth import login
from django.contrib.auth.hashers import check_password
from django.contrib.auth.models import User
from django.contrib.sessions.models import Session
from django.db import transaction
from django.http import JsonResponse
from django.middleware.csrf import get_token
from django.utils import timezone
from django.utils.crypto import constant_time_compare

from .audit import record_audit
from .mfa import (
    ENROLLMENT, LOGIN_CHALLENGE, backup_digest, make_backup_codes, matching_step,
    pending_stage, read_secret, secret_cipher, stage_expiry,
)
from .models import AdministratorMFA, AuditEvent, UserSessionVersion
from .rate_limits import allow, reset
from .session_access import SESSION_VERSION_KEY, session_version
from .views import body, endpoint, error, string, string_password, user_data


@endpoint("POST", allow_mfa_setup=True)
def start_setup(request):
    user = request.user
    if not user.is_superuser:
        return error("La activación está disponible para cuentas administradoras.", 403)
    password = string_password(body(request).get("password"))
    if AdministratorMFA.objects.filter(user=user).exists():
        return error("La cuenta ya tiene un autenticador configurado.", 409)
    if not allow("mfa-setup", user.pk, 5, 300):
        return error("Demasiados intentos. Espera cinco minutos.", 429)
    if not check_password(password, user.password):
        return error("La contraseña actual no es correcta.")
    try:
        cipher = secret_cipher()
    except ValueError as exc:
        return error(str(exc), 503)
    secret = pyotp.random_base32()
    encrypted = cipher.encrypt(f"{user.pk}:{secret}".encode("ascii")).decode("ascii")
    request.session[ENROLLMENT] = {
        "secret": encrypted, "expires": stage_expiry(), "attempts": 0, "auth_hash": user.get_session_auth_hash(),
    }
    reset("mfa-setup", user.pk)
    return JsonResponse({"secret": secret, "username": user.username})


@endpoint("POST", allow_mfa_setup=True)
def finish_setup(request):
    if not request.user.is_superuser:
        return error("La activación está disponible para cuentas administradoras.", 403)
    stage = pending_stage(request, ENROLLMENT)
    if not stage:
        return error("La configuración venció. Iníciala de nuevo.", 410)
    code = string(body(request).get("code"), 6)
    if not allow("mfa-enrollment-code", request.user.pk, 10, 300):
        return error("Demasiados intentos. Espera cinco minutos.", 429)
    with transaction.atomic():
        user = User.objects.select_for_update().filter(pk=request.user.pk, is_superuser=True, is_active=True).first()
        if (not user or not constant_time_compare(user.get_session_auth_hash(), stage["auth_hash"])
                or request.session.get(SESSION_VERSION_KEY) != session_version(request.user.pk)):
            return error("La sesión cambió. Vuelve a iniciar sesión.", 401)
        if AdministratorMFA.objects.filter(user=user).exists():
            return error("La cuenta ya tiene un autenticador configurado.", 409)
        try:
            secret = read_secret(secret_cipher(), stage["secret"].encode("ascii"), user.pk)
        except ValueError as exc:
            return error(str(exc), 503)
        step = matching_step(secret, code)
        if step is None:
            stage["attempts"] += 1
            if stage["attempts"] >= 5:
                request.session.pop(ENROLLMENT, None)
                return error("Demasiados intentos. Inicia la configuración de nuevo.", 429)
            request.session[ENROLLMENT] = stage
            return error("El código del autenticador no es válido.")
        codes, digests = make_backup_codes(user.pk)
        AdministratorMFA.objects.create(
            user=user, encrypted_secret=stage["secret"].encode("ascii"), last_step=step, backup_digests=digests,
        )
        version, _ = UserSessionVersion.objects.update_or_create(user=user, defaults={"version": uuid4()})
        request.session[SESSION_VERSION_KEY] = str(version.version)
        request.session.pop(ENROLLMENT, None)
        record_audit(AuditEvent.Action.MFA_ENABLED, user, user.pk, user.username)
    return JsonResponse({"backup_codes": codes}, status=201)


@endpoint("POST", public=True)
def verify_login(request):
    challenge = pending_stage(request, LOGIN_CHALLENGE)
    if not challenge:
        return error("La verificación venció. Vuelve a introducir tu contraseña.", 410)
    code = string(body(request).get("code"), 32).replace("-", "").upper()
    with transaction.atomic():
        user = User.objects.select_for_update().filter(pk=challenge["user"], is_active=True).first()
        if (not user or not constant_time_compare(user.get_session_auth_hash(), challenge["auth_hash"])
                or session_version(user.pk) != challenge["version"]
                or not Session.objects.filter(session_key=request.session.session_key).exists()):
            request.session.pop(LOGIN_CHALLENGE, None)
            return error("La sesión cambió. Vuelve a introducir tu contraseña.", 410)
        device = AdministratorMFA.objects.filter(user=user).first()
        if not device:
            request.session.pop(LOGIN_CHALLENGE, None)
            return error("La sesión cambió. Vuelve a introducir tu contraseña.", 410)
        now = timezone.now()
        if device.locked_until and device.locked_until > now:
            return error("Demasiados intentos. Espera cinco minutos.", 429)
        if device.locked_until:
            device.failed_attempts = 0
            device.locked_until = None

        step, used_backup = None, None
        if fullmatch(r"[A-F0-9]{24}", code):
            digest = backup_digest(user.pk, code)
            used_backup = next((saved for saved in device.backup_digests if constant_time_compare(saved, digest)), None)
        elif fullmatch(r"[0-9]{6}", code):
            try:
                secret = read_secret(secret_cipher(), device.encrypted_secret, user.pk)
            except ValueError as exc:
                return error(str(exc), 503)
            step = matching_step(secret, code, device.last_step)
        if step is None and used_backup is None:
            device.failed_attempts += 1
            if device.failed_attempts >= 5:
                device.locked_until = now + timedelta(minutes=5)
            device.save(update_fields=["failed_attempts", "locked_until"])
            return error("El código es incorrecto o ya se usó.")

        if step is not None:
            device.last_step = step
        if used_backup:
            device.backup_digests.remove(used_backup)
        device.failed_attempts = 0
        device.locked_until = None
        device.save(update_fields=["last_step", "backup_digests", "failed_attempts", "locked_until"])
        request.session.pop(LOGIN_CHALLENGE, None)
        login(request, user, backend=challenge["backend"])
        request.session[SESSION_VERSION_KEY] = challenge["version"]
    if account_key := challenge.get("throttle_account"):
        reset("login-account", account_key)
    return JsonResponse({"user": user_data(user), "csrf": get_token(request)})


@endpoint("POST", public=True)
def cancel_login(request):
    request.session.pop(LOGIN_CHALLENGE, None)
    return JsonResponse({"user": None, "csrf": get_token(request)})

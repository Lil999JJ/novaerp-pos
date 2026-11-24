import re
from datetime import timedelta
from secrets import token_urlsafe
from uuid import uuid4

from django.contrib.auth import logout
from django.contrib.auth.models import Group, User
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.paginator import InvalidPage, Paginator
from django.db import IntegrityError, transaction
from django.db.models import Prefetch, Q
from django.http import JsonResponse
from django.utils import timezone
from django.utils.crypto import constant_time_compare, salted_hmac

from .audit import record_audit
from .models import AuditEvent, PasswordRecovery, UserSessionVersion
from .roles import ROLE_PERMISSIONS
from .views import body, endpoint, error, string, string_password


def operational_users():
    return User.objects.filter(is_staff=False, is_superuser=False)


def operator_roles():
    return Group.objects.filter(name__in=ROLE_PERMISSIONS).order_by("name")


def selected_roles(data):
    names = data.get("roles")
    if not isinstance(names, list) or not 1 <= len(names) <= len(ROLE_PERMISSIONS):
        raise ValidationError("Selecciona al menos un rol de NovaERP.")
    if any(not isinstance(name, str) or name not in ROLE_PERMISSIONS for name in names) or len(set(names)) != len(names):
        raise ValidationError("Selecciona roles de NovaERP válidos.")
    roles = list(operator_roles().filter(name__in=names))
    if len(roles) != len(names):
        raise ValidationError("Los perfiles todavía no están configurados en el servidor.")
    return roles


def account_data(user, roles):
    return {"id": user.pk, "username": user.username, "name": user.get_full_name(),
            "active": user.is_active, "roles": [role.name for role in roles]}


@endpoint("GET", "POST")
def users(request):
    if not request.user.is_superuser:
        return error("Solo la administración puede gestionar usuarios.", 403)
    if request.method == "GET":
        search = string(request.GET.get("q", ""), 150)
        if "\x00" in search:
            return error("Escribe un usuario o nombre válido.")
        accounts = operational_users().order_by("username", "id").prefetch_related(
            Prefetch("groups", queryset=operator_roles(), to_attr="nova_roles"),
        )
        if search:
            accounts = accounts.filter(Q(username__icontains=search) | Q(first_name__icontains=search) | Q(last_name__icontains=search))
        try:
            page = Paginator(accounts, 25).page(request.GET.get("page", 1))
        except InvalidPage:
            return error("La página solicitada no es válida.")
        return JsonResponse({"users": [account_data(user, user.nova_roles) for user in page],
                             "roles": list(operator_roles().values_list("name", flat=True)), "has_next": page.has_next()})

    data = body(request)
    if set(data) - {"username", "first_name", "last_name", "password", "roles"}:
        return error("La solicitud incluye campos que no se pueden configurar.")
    user = User(username=User.normalize_username(string(data["username"], 150)),
                first_name=string(data.get("first_name", ""), 150), last_name=string(data.get("last_name", ""), 150))
    if "\x00" in user.get_full_name():
        return error("Escribe un nombre válido.")
    password = string_password(data["password"])
    try:
        roles = selected_roles(data)
        user.username = User._meta.get_field("username").clean(user.username, user)
        validate_password(password, user)
    except ValidationError as exc:
        return error(" ".join(exc.messages))
    user.set_password(password)
    try:
        with transaction.atomic():
            user.save(force_insert=True)
            user.groups.add(*roles)
            record_audit(AuditEvent.Action.ACCOUNT_CREATED, request.user, user.pk, user.username,
                         "Roles: " + ", ".join(role.name for role in roles))
    except IntegrityError:
        return error("Ese nombre de usuario ya está registrado.", 409)
    return JsonResponse({"user": account_data(user, roles)}, status=201)


@endpoint("POST")
def change_roles(request, user_id):
    if not request.user.is_superuser:
        return error("Solo la administración puede cambiar roles.", 403)
    data = body(request)
    if set(data) != {"roles"}:
        return error("La solicitud debe contener solo los roles.")
    try:
        roles = selected_roles(data)
    except ValidationError as exc:
        return error(" ".join(exc.messages))
    with transaction.atomic():
        user = operational_users().select_for_update().filter(pk=user_id).first()
        if user is None:
            return error("No encontramos un usuario operativo con ese número.", 404)
        previous = list(user.groups.filter(name__in=ROLE_PERMISSIONS).order_by("name"))
        before, after = [role.name for role in previous], [role.name for role in roles]
        if before != after:
            user.groups.remove(*(role for role in previous if role.name not in after))
            user.groups.add(*roles)
            UserSessionVersion.objects.update_or_create(user=user, defaults={"version": uuid4()})
            record_audit(AuditEvent.Action.ROLES_CHANGED, request.user, user.pk, user.username,
                         f"Antes: {', '.join(before) or 'Sin roles'} · Después: {', '.join(after)}")
    return JsonResponse({"user": account_data(user, roles)})


@endpoint("POST")
def change_access(request, user_id):
    if not request.user.is_superuser:
        return error("Solo la administración puede cambiar el acceso de usuarios.", 403)
    data = body(request)
    action = data.get("action")
    if set(data) != {"action"} or action not in ("activate", "deactivate", "revoke"):
        return error("Selecciona una acción de acceso válida.")
    with transaction.atomic():
        user = operational_users().select_for_update().filter(pk=user_id).first()
        if user is None:
            return error("No encontramos un usuario operativo con ese número.", 404)
        new_status = user.is_active if action == "revoke" else action == "activate"
        if action == "revoke" or user.is_active != new_status:
            UserSessionVersion.objects.update_or_create(user=user, defaults={"version": uuid4()})
            PasswordRecovery.objects.filter(user=user).delete()
            actions = {
                "activate": AuditEvent.Action.ACCOUNT_ACTIVATED,
                "deactivate": AuditEvent.Action.ACCOUNT_DEACTIVATED,
                "revoke": AuditEvent.Action.SESSIONS_REVOKED,
            }
            record_audit(actions[action], request.user, user.pk, user.username)
        if user.is_active != new_status:
            user.is_active = new_status
            user.save(update_fields=["is_active"])
    return JsonResponse({"active": user.is_active})


def recovery_digest(user, token):
    return salted_hmac("novaerp.password-recovery", f"{user.password}:{token}", algorithm="sha256").hexdigest()


@endpoint("POST")
def issue_recovery(request, user_id):
    if not request.user.is_superuser:
        return error("Solo la administración puede generar enlaces de recuperación.", 403)
    token = token_urlsafe(32)
    with transaction.atomic():
        user = operational_users().select_for_update().filter(pk=user_id, is_active=True).first()
        if user is None:
            return error("No encontramos una cuenta operativa activa.", 404)
        expiry = timezone.now() + timedelta(minutes=30)
        PasswordRecovery.objects.update_or_create(user=user, defaults={
            "token_digest": recovery_digest(user, token), "expires_at": expiry,
        })
        record_audit(AuditEvent.Action.RECOVERY_ISSUED, request.user, user.pk, user.username)
    return JsonResponse({"fragment": f"recuperar/{user.pk}/{token}", "expires_at": expiry}, status=201)


@endpoint("POST", public=True)
def redeem_recovery(request, user_id):
    data = body(request)
    token = data.get("token")
    invalid_link = "Este enlace venció, ya se usó o fue reemplazado. Solicita otro a Administración."
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return error(invalid_link)
    password = string_password(data.get("password"))

    candidate = PasswordRecovery.objects.select_related("user").filter(
        user_id=user_id, expires_at__gt=timezone.now(), user__is_active=True,
    ).first()
    if not candidate or not constant_time_compare(candidate.token_digest, recovery_digest(candidate.user, token)):
        return error(invalid_link)

    with transaction.atomic():
        user = operational_users().select_for_update().filter(pk=user_id, is_active=True).first()
        recovery = PasswordRecovery.objects.filter(user_id=user_id, expires_at__gt=timezone.now()).first() if user else None
        if not recovery or not constant_time_compare(recovery.token_digest, recovery_digest(user, token)):
            return error(invalid_link)
        try:
            validate_password(password, user)
        except ValidationError as exc:
            return error(" ".join(exc.messages))
        user.set_password(password)
        user.save(update_fields=["password"])
        recovery.delete()
        record_audit(AuditEvent.Action.PASSWORD_RECOVERED, user, user.pk, user.username)
    if request.user.pk == user.pk:
        logout(request)
    return JsonResponse({"ok": True})

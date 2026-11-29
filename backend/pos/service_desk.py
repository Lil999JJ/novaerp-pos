from uuid import uuid4

from django.contrib.auth.models import Group, User
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.db.models import Count, F, Q
from django.http import JsonResponse

from .audit import record_audit
from .models import (
    AuditEvent, Customer, PasswordRecovery, Service, ServiceClient, ServiceEmployee,
    ServiceRequest, ServiceStatusHistory, UserSessionVersion,
)
from .rate_limits import allow, client_address
from .session_access import SESSION_VERSION_KEY, session_version
from .views import body, endpoint, error, money, string


def required(value, limit):
    value = string(value, limit)
    if not value or "\x00" in value:
        raise ValueError("Campo obligatorio")
    return value


def email_address(value):
    value = required(value, 150).lower()
    validate_email(value)
    return value


def create_account(data):
    email = email_address(data["email"])
    user = User(username=email, email=email, first_name=required(data["name"], 140))
    password = required(data["password"], 128)
    if password != data["password"]:
        raise ValidationError("La contraseña no debe empezar ni terminar con espacios.")
    validate_password(password, user)
    user.set_password(password)
    user.save()
    return user


PORTAL_ROLE_GROUPS = {
    "employee": "Portal académico - Empleado",
    "client": "Portal académico - Cliente",
}


def permission(user):
    if not user.is_active:
        return ""
    if user.is_superuser:
        return "admin"
    assigned = set(user.groups.filter(name__in=PORTAL_ROLE_GROUPS.values()).values_list("name", flat=True))
    if PORTAL_ROLE_GROUPS["client"] not in assigned and ServiceEmployee.objects.filter(user=user).exists():
        return "employee"
    if PORTAL_ROLE_GROUPS["employee"] not in assigned and ServiceClient.objects.filter(user=user, active=True).exists():
        return "client"
    return ""


@endpoint("GET")
def portal_accounts(request):
    if permission(request.user) != "admin":
        return error("Solo la administración puede gestionar roles.", 403)
    users = User.objects.filter(
        Q(is_superuser=True) | Q(serviceclient__isnull=False) | Q(serviceemployee__isnull=False),
    ).order_by("first_name", "username")
    return JsonResponse({"accounts": [
        {"id": user.pk, "name": user.get_full_name() or user.username, "username": user.username,
         "role": permission(user), "editable": user.is_active and user.pk != request.user.pk,
         "client_profile": ServiceClient.objects.filter(user=user, active=True).exists(),
         "employee_profile": ServiceEmployee.objects.filter(user=user).exists()}
        for user in users
    ]})


@endpoint("POST")
def change_portal_role(request, user_id):
    if permission(request.user) != "admin":
        return error("Solo la administración puede cambiar roles.", 403)
    data = body(request)
    if set(data) != {"role"} or data["role"] not in ("admin", "employee", "client"):
        return error("Selecciona un rol válido.")
    if request.user.pk == user_id:
        return error("Tu propia cuenta no se puede modificar desde aquí.", 403)
    role = data["role"]
    with transaction.atomic():
        locked = User.objects.select_for_update().filter(pk__in=(request.user.pk, user_id)).order_by("pk")
        accounts = {user.pk: user for user in locked}
        actor = accounts.get(request.user.pk)
        user = accounts.get(user_id)
        if (actor is None or permission(actor) != "admin"
                or request.session.get(SESSION_VERSION_KEY) != session_version(actor.pk)):
            return error("La sesión administrativa cambió. Vuelve a iniciar sesión.", 403)
        if user is None or not user.is_active:
            return error("La cuenta no está disponible.", 404)
        has_client = ServiceClient.objects.filter(user=user, active=True).exists()
        has_employee = ServiceEmployee.objects.filter(user=user).exists()
        if not (user.is_superuser or has_client or has_employee):
            return error("La cuenta no pertenece al portal.", 404)
        if (role == "client" and not has_client) or (role == "employee" and not has_employee):
            return error("La cuenta necesita un perfil activo del rol seleccionado.", 409)
        previous = permission(user)
        if previous != role:
            assigned = list(user.groups.filter(name__in=PORTAL_ROLE_GROUPS.values()))
            user.groups.remove(*assigned)
            if role in PORTAL_ROLE_GROUPS:
                group, _ = Group.objects.get_or_create(name=PORTAL_ROLE_GROUPS[role])
                user.groups.add(group)
            user.is_superuser = user.is_staff = role == "admin"
            user.save(update_fields=["is_superuser", "is_staff"])
            UserSessionVersion.objects.update_or_create(user=user, defaults={"version": uuid4()})
            PasswordRecovery.objects.filter(user=user).delete()
            record_audit(AuditEvent.Action.ROLES_CHANGED, actor, user.pk, user.username, f"{previous} → {role}")
    return JsonResponse({"role": role})


def client_data(data):
    document = string(data.get("document", ""), 11)
    if document and (not document.isascii() or not document.isdecimal()):
        raise ValidationError("La identificación debe contener solo dígitos.")
    return {
        "name": required(data["name"], 140),
        "document": document or None,
        "email": email_address(data["email"]),
        "phone": string(data.get("phone", ""), 32),
    }


@endpoint("POST", public=True)
def register(request):
    if not allow("service-registration", client_address(request), 15, 3600):
        return error("Intenta nuevamente más tarde.", 429)
    data = body(request)
    try:
        with transaction.atomic():
            user = create_account(data)
            customer = Customer.objects.create(**client_data(data))
            ServiceClient.objects.create(user=user, customer=customer, address=string(data.get("address", ""), 250))
    except ValidationError as exc:
        return error(" ".join(exc.messages))
    except IntegrityError:
        return error("El correo o la identificación ya está registrada.", 409)
    return JsonResponse({"registered": True}, status=201)


def visible_requests(user, role):
    requests = ServiceRequest.objects.all()
    if role == "employee":
        return requests.filter(employee__user=user)
    if role == "client":
        return requests.filter(client__user=user)
    return requests


@endpoint("GET")
def workspace(request):
    user = request.user
    role = permission(user)
    if not role:
        return error("Esta cuenta no tiene acceso al portal.", 403)
    requests = visible_requests(user, role)
    statuses = dict(requests.values_list("status").annotate(total=Count("id")))
    payload = {
        "role": role,
        "services": list(Service.objects.order_by("name").values("id", "name", "description", "price")),
        "requests": list(requests.order_by("-created_at", "-id").values(
            "id", "status", "priority", "description", "created_at", "client_id", "service_id", "employee_id",
            client_name=F("client__customer__name"), service_name=F("service__name"),
            employee_name=F("employee__user__first_name"),
        )),
    }
    if role == "admin":
        payload["clients"] = list(ServiceClient.objects.order_by("customer__name").values(
            "id", "active", "address", "user_id", name=F("customer__name"), email=F("customer__email"),
            document=F("customer__document"), phone=F("customer__phone"),
        ))
        payload["employees"] = list(ServiceEmployee.objects.order_by("user__first_name").values(
            "id", "available", "specialty", "user_id", name=F("user__first_name"), email=F("user__email"),
        ))
        payload["report"] = {
            "clients": len(payload["clients"]), "total": sum(statuses.values()), "statuses": statuses,
            "services": list(Service.objects.annotate(total=Count("servicerequest")).order_by("-total", "name").values("name", "total")),
            "employees": list(ServiceEmployee.objects.annotate(
                name=F("user__first_name"), total=Count("servicerequest"),
                completed=Count("servicerequest", filter=Q(servicerequest__status=ServiceRequest.Status.DONE)),
            ).order_by("-completed", "name").values("name", "total", "completed")),
        }
    return JsonResponse(payload)


def save_client(data):
    fields = client_data(data)
    address = string(data.get("address", ""), 250)
    if not data.get("id"):
        customer = Customer.objects.create(**fields)
        ServiceClient.objects.create(customer=customer, address=address)
        return
    client = ServiceClient.objects.select_for_update().get(pk=data["id"])
    active = data["active"]
    if type(active) is not bool:
        raise ValueError("Estado inválido")
    Customer.objects.filter(pk=client.customer_id).update(**fields)
    client.active = active
    client.address = address
    client.save(update_fields=["active", "address"])


def save_employee(data):
    specialty = required(data["specialty"], 140)
    available = data["available"]
    if type(available) is not bool:
        raise ValueError("Disponibilidad inválida")
    if not data.get("id"):
        ServiceEmployee.objects.create(user=create_account(data), specialty=specialty, available=available)
        return
    employee = ServiceEmployee.objects.select_for_update().get(pk=data["id"])
    email = email_address(data["email"])
    User.objects.filter(pk=employee.user_id).update(
        first_name=required(data["name"], 140), username=email, email=email,
    )
    employee.specialty = specialty
    employee.available = available
    employee.save(update_fields=["specialty", "available"])


def save_service(data):
    fields = {"name": required(data["name"], 140), "description": string(data.get("description", ""), 2000),
              "price": money(data["price"])}
    if data.get("id"):
        if not Service.objects.filter(pk=data["id"]).update(**fields):
            raise Service.DoesNotExist
    else:
        Service.objects.create(**fields)


@endpoint("POST")
def save_directory(request, directory):
    if permission(request.user) != "admin":
        return error("Se requiere una cuenta administradora.", 403)
    handler = {"clients": save_client, "employees": save_employee, "services": save_service}.get(directory)
    if handler is None:
        return error("Directorio desconocido.", 404)
    try:
        with transaction.atomic():
            handler(body(request))
    except (ServiceClient.DoesNotExist, ServiceEmployee.DoesNotExist, Service.DoesNotExist):
        return error("Registro no encontrado.", 404)
    except ValidationError as exc:
        return error(" ".join(exc.messages))
    except IntegrityError:
        return error("Ya existe un registro con esos datos.", 409)
    return JsonResponse({"saved": True})


@endpoint("POST")
def create_request(request):
    role = permission(request.user)
    if role not in ("admin", "client"):
        return error("No tienes permiso para crear solicitudes.", 403)
    data = body(request)
    if data["priority"] not in ServiceRequest.Priority.values:
        return error("Selecciona una prioridad válida.")
    with transaction.atomic():
        clients = ServiceClient.objects.select_for_update().filter(active=True)
        client = (clients.filter(pk=data["client_id"]) if role == "admin" else clients.filter(user=request.user)).first()
        service = Service.objects.filter(pk=data["service_id"]).first()
        if client is None or service is None:
            return error("Selecciona un cliente activo y un servicio válido.")
        item = ServiceRequest.objects.create(
            client=client, service=service, priority=data["priority"], description=required(data["description"], 2000),
        )
        ServiceStatusHistory.objects.create(request=item, actor=request.user, current=item.status)
    return JsonResponse({"id": item.pk}, status=201)


@endpoint("GET", "POST")
def request_detail(request, request_id):
    role = permission(request.user)
    if not role:
        return error("Acceso restringido.", 403)
    items = visible_requests(request.user, role)
    if request.method == "GET":
        item = items.filter(pk=request_id).first()
        if item is None:
            return error("Solicitud no encontrada.", 404)
        return JsonResponse({"history": list(item.history.order_by("created_at", "id").values(
            "previous", "current", "created_at", actor_name=F("actor__first_name"),
        ))})
    if role == "client":
        return error("No tienes permiso para actualizar solicitudes.", 403)
    data = body(request)
    status = data["status"]
    if status not in ServiceRequest.Status.values:
        return error("Selecciona un estado válido.")
    with transaction.atomic():
        # Scope employees through a subquery so PostgreSQL locks only the request row.
        item = ServiceRequest.objects.select_for_update().filter(
            pk=request_id, pk__in=items.values("pk"),
        ).first()
        if item is None:
            return error("Solicitud no encontrada.", 404)
        if role == "admin":
            employee_id = data.get("employee_id")
            if employee_id is not None and employee_id != item.employee_id:
                if not ServiceEmployee.objects.filter(pk=employee_id, available=True).exists():
                    return error("Selecciona un empleado disponible.")
            item.employee_id = employee_id
        if item.status != status:
            ServiceStatusHistory.objects.create(request=item, actor=request.user, previous=item.status, current=status)
            item.status = status
        item.save(update_fields=["status", "employee"])
    return JsonResponse({"saved": True})


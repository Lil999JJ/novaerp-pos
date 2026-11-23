from uuid import UUID

from django.db import IntegrityError, transaction
from django.db.models import F, OuterRef, Subquery
from django.http import JsonResponse
from django.utils import timezone

from .models import Product, StockCount, StockMovement
from .views import body, endpoint, error, object_id, string


def last_movement_id(product_id):
    return StockMovement.objects.filter(product_id=product_id).order_by("-id").values_list(
        "id", flat=True,
    ).first()


@endpoint("GET")
def stock_movements(request, product_id):
    if not request.user.has_perm("pos.view_stockmovement"):
        return error("No tienes permiso para consultar movimientos.", 403)
    latest = StockMovement.objects.filter(product_id=OuterRef("pk")).order_by("-id")
    product = Product.objects.filter(pk=product_id).annotate(
        last_movement_id=Subquery(latest.values("id")[:1]),
    ).values("stock", "last_movement_id").first()
    if product is None:
        return error("No encontramos el producto.", 404)
    rows = StockMovement.objects.filter(
        product_id=product_id, pk__lte=product["last_movement_id"] or 0,
    ).order_by("-id").values(
        "id", "created_at", "kind", "delta", "balance", "sale_id", "receipt_id", "stock_count_id",
        "actor__username", order_id=F("receipt__order_id"), return_id=F("return_line__sale_return_id"),
    )[:100]
    return JsonResponse({**product, "movements": list(rows)})


def stock_quantity(value):
    if type(value) is not int or not 0 <= value <= 2147483647:
        raise ValueError("Cantidad inválida")
    return value


@endpoint("GET", "POST")
def stock_counts(request, product_id):
    if not request.user.has_perm("pos.view_stockcount"):
        return error("No tienes permiso para consultar conteos.", 403)
    if request.method == "GET":
        if not Product.objects.filter(pk=product_id).exists():
            return error("No encontramos el producto.", 404)
        counts = StockCount.objects.filter(product_id=product_id).order_by("-id").values(
            "id", "expected_stock", "counted_stock", "reason", "status", "created_at", "reviewed_at",
            recorded_by=F("created_by__username"), reviewer=F("reviewed_by__username"),
        )[:50]
        return JsonResponse({"counts": list(counts)})
    if not request.user.has_perms(("pos.add_stockcount", "pos.view_stockmovement")):
        return error("No tienes permiso para registrar conteos.", 403)
    data = body(request)
    reference = UUID(str(data["reference"]))
    expected = stock_quantity(data["expected_stock"])
    counted = stock_quantity(data["counted_stock"])
    movement_id = data["expected_movement_id"]
    if movement_id is not None:
        object_id(movement_id)
    reason = string(data["reason"], 240)
    if not reason:
        return error("Escribe el motivo del conteo.")
    with transaction.atomic():
        product = Product.objects.select_for_update().filter(pk=product_id).first()
        if product is None:
            return error("No encontramos el producto.", 404)
        existing = StockCount.objects.filter(reference=reference).first()
        if existing:
            if (
                existing.product_id != product_id or existing.created_by_id != request.user.pk
                or (existing.expected_stock, existing.expected_movement_id, existing.counted_stock, existing.reason)
                != (expected, movement_id, counted, reason)
            ):
                return error("Esta referencia ya se usó para otro conteo. Actualiza el historial.", 409)
            return JsonResponse({"id": existing.pk})
        if product.stock != expected or last_movement_id(product_id) != movement_id:
            return error("El inventario cambió. Actualiza el saldo y vuelve a contar.", 409)
        try:
            with transaction.atomic():
                count = StockCount.objects.create(
                    product=product, reference=reference, expected_stock=expected,
                    expected_movement_id=movement_id, counted_stock=counted, reason=reason,
                    status=StockCount.Status.MATCHED if counted == expected else StockCount.Status.PENDING,
                    created_by=request.user,
                )
        except IntegrityError:
            return error("Esta referencia ya se usó para otro conteo.", 409)
        return JsonResponse({"id": count.pk}, status=201)


@endpoint("POST")
def review_count(request, product_id, count_id):
    if not request.user.has_perms(("pos.view_stockcount", "pos.change_stockcount")):
        return error("No tienes permiso para revisar conteos.", 403)
    action = body(request)["action"]
    if action not in ("apply", "reject"):
        return error("Selecciona una acción válida.")
    status = StockCount.Status.APPLIED if action == "apply" else StockCount.Status.REJECTED
    with transaction.atomic():
        product = Product.objects.select_for_update().filter(pk=product_id).first()
        if product is None:
            return error("No encontramos el producto.", 404)
        count = StockCount.objects.filter(pk=count_id, product=product).first()
        if count is None:
            return error("No encontramos ese conteo.", 404)
        if count.status == status:
            return JsonResponse({"id": count.id, "status": status})
        if count.status != StockCount.Status.PENDING:
            return error("Este conteo ya no está pendiente.", 409)
        if action == "apply":
            if (
                product.stock != count.expected_stock
                or last_movement_id(product_id) != count.expected_movement_id
            ):
                status = StockCount.Status.STALE
            else:
                delta = count.counted_stock - product.stock
                product.stock = count.counted_stock
                product.save(update_fields=["stock"])
                StockMovement.objects.create(
                    product=product, actor=request.user, kind=StockMovement.Kind.ADJUSTMENT,
                    delta=delta, balance=product.stock, stock_count=count,
                )
        count.status = status
        count.reviewed_by = request.user
        count.reviewed_at = timezone.now()
        count.save(update_fields=["status", "reviewed_by", "reviewed_at"])
        if status == StockCount.Status.STALE:
            return error("Hubo movimientos desde el conteo. Registra un nuevo conteo antes de ajustar.", 409)
        return JsonResponse({"id": count.id, "status": status})

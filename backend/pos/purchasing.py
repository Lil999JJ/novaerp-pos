import hashlib
import json
import re
import unicodedata
from uuid import UUID

from django.db import IntegrityError, transaction
from django.db.models import Prefetch, Q
from django.http import JsonResponse

from .models import Product, PurchaseOrder, PurchaseOrderLine, PurchaseReceipt, StockMovement, Supplier
from .views import CONTACT_FIELDS, body, endpoint, error, item_quantities, money, object_id, save_contact, string


ORDER_FIELDS = ("id", "supplier_name", "supplier_invoice_number", "created_at", "status", "total")
DOCUMENT_CONFLICT = "Ya existe un proveedor con ese documento."
INVOICE_CONFLICT = "Esa factura ya está asociada a una orden de este proveedor."


def invoice_reference(value):
    value = string(value, 80)
    normalized = " ".join(unicodedata.normalize("NFKC", value).upper().split())
    if len(normalized) > 80 or any(unicodedata.category(character).startswith("C") for character in normalized):
        raise ValueError("Número de factura inválido.")
    return normalized


@endpoint("GET", "POST")
def suppliers(request):
    if request.method == "POST":
        if not request.user.has_perm("pos.add_supplier"):
            return error("No tienes permiso para registrar proveedores.", 403)
        return save_contact(request, Supplier(), "supplier", DOCUMENT_CONFLICT)
    if not request.user.has_perm("pos.view_supplier"):
        return error("No tienes permiso para consultar proveedores.", 403)
    search = string(request.GET.get("q", ""), 140)
    rows = Supplier.objects.all()
    if search:
        document = re.sub(r"[-\s]", "", search)
        matches = Q(name__icontains=search)
        if document.isascii() and document.isdigit():
            matches |= Q(document__startswith=document)
        rows = rows.filter(matches)
    return JsonResponse({"suppliers": list(rows.values(*CONTACT_FIELDS)[:100])})


@endpoint("POST")
def supplier_detail(request, supplier_id):
    if not request.user.has_perm("pos.change_supplier"):
        return error("No tienes permiso para editar proveedores.", 403)
    supplier = Supplier.objects.filter(pk=supplier_id).first()
    if supplier is None:
        return error("No encontramos el proveedor.", 404)
    return save_contact(request, supplier, "supplier", DOCUMENT_CONFLICT)


@endpoint("GET", "POST")
def orders(request):
    if request.method == "GET":
        if not request.user.has_perm("pos.view_purchaseorder"):
            return error("No tienes permiso para consultar órdenes.", 403)
        rows = PurchaseOrder.objects.order_by("-id").values(*ORDER_FIELDS)[:100]
        return JsonResponse({"orders": list(rows)})
    if not request.user.has_perms(("pos.add_purchaseorder", "pos.view_supplier")):
        return error("No tienes permiso para emitir órdenes.", 403)
    data = body(request)
    invoice = invoice_reference(data.get("supplier_invoice_number", ""))
    supplier = Supplier.objects.filter(pk=object_id(data["supplier_id"])).first()
    if supplier is None:
        return error("No encontramos el proveedor.", 404)
    quantities = item_quantities(data["items"])
    costs = {item["product"]: money(item["unit_cost"]) for item in data["items"]}
    if any(cost <= 0 for cost in costs.values()):
        return error("El costo de cada producto debe ser mayor que cero.")
    products = list(Product.objects.filter(pk__in=quantities, active=True).order_by("id"))
    if len(products) != len(quantities):
        return error("Hay productos que ya no están disponibles.", 409)
    total = money(sum(costs[pid] * count for pid, count in quantities.items()))
    try:
        with transaction.atomic():
            order = PurchaseOrder.objects.create(
                supplier=supplier, supplier_name=supplier.name, created_by=request.user, total=total,
                supplier_invoice_number=invoice,
            )
            PurchaseOrderLine.objects.bulk_create([
                PurchaseOrderLine(
                    order=order, product=product, name=product.name,
                    quantity=quantities[product.pk], unit_cost=costs[product.pk],
                )
                for product in products
            ])
    except IntegrityError:
        if invoice and PurchaseOrder.objects.filter(supplier=supplier, supplier_invoice_number=invoice).exists():
            return error(INVOICE_CONFLICT, 409)
        raise
    return JsonResponse({"id": order.pk}, status=201)


@endpoint("POST")
def attach_invoice(request, order_id):
    if not request.user.has_perms(("pos.add_purchaseorder", "pos.view_supplier")):
        return error("No tienes permiso para asociar facturas a órdenes.", 403)
    invoice = invoice_reference(body(request)["supplier_invoice_number"])
    if not invoice:
        return error("Escribe el número de factura del proveedor.")
    try:
        with transaction.atomic():
            order = PurchaseOrder.objects.select_for_update().filter(pk=order_id).first()
            if order is None:
                return error("No encontramos la orden.", 404)
            if order.supplier_invoice_number and order.supplier_invoice_number != invoice:
                return error("Esta orden ya tiene una factura asociada.", 409)
            if not order.supplier_invoice_number:
                order.supplier_invoice_number = invoice
                order.save(update_fields=["supplier_invoice_number"])
    except IntegrityError:
        if PurchaseOrder.objects.filter(supplier_id=order.supplier_id, supplier_invoice_number=invoice).exists():
            return error(INVOICE_CONFLICT, 409)
        raise
    return JsonResponse({"supplier_invoice_number": invoice})


@endpoint("GET")
def order_detail(request, order_id):
    if not request.user.has_perm("pos.view_purchaseorder"):
        return error("No tienes permiso para consultar órdenes.", 403)
    order = PurchaseOrder.objects.filter(pk=order_id).first()
    if order is None:
        return error("No encontramos la orden.", 404)
    lines = list(order.lines.order_by("id").values(
        "product_id", "name", "quantity", "received", "unit_cost",
    ))
    receipts = order.receipts.select_related("received_by").prefetch_related(Prefetch(
        "stockmovement_set",
        queryset=StockMovement.objects.order_by("id"),
        to_attr="movements",
    )).order_by("-id")[:25]
    return JsonResponse({"order": {
        **{field: getattr(order, field) for field in ORDER_FIELDS},
        "lines": lines,
        "receipts": [
            {
                "id": receipt.id, "created_at": receipt.created_at,
                "received_by": receipt.received_by.get_username(),
                "delivery_note": receipt.delivery_note,
                "items": [
                    {"product_id": movement.product_id, "quantity": movement.delta}
                    for movement in receipt.movements
                ],
            }
            for receipt in receipts
        ],
    }})


@endpoint("POST")
def receive_order(request, order_id):
    if not request.user.has_perms(("pos.view_purchaseorder", "pos.add_purchasereceipt")):
        return error("No tienes permiso para recibir mercancía.", 403)
    data = body(request)
    reference = UUID(str(data["reference"]))
    quantities = item_quantities(data["items"])
    delivery_note = string(data.get("delivery_note", ""), 80)
    serialized = json.dumps([order_id, sorted(quantities.items()), delivery_note])
    fingerprint = hashlib.sha256(serialized.encode()).hexdigest()
    with transaction.atomic():
        order = PurchaseOrder.objects.select_for_update().filter(pk=order_id).first()
        if order is None:
            return error("No encontramos la orden.", 404)
        existing = PurchaseReceipt.objects.filter(reference=reference).first()
        if existing:
            if (
                existing.order_id != order_id or existing.fingerprint != fingerprint
                or existing.received_by_id != request.user.pk
            ):
                return error("La referencia de esta recepción ya está en uso.", 409)
            return JsonResponse({"id": existing.pk})
        lines = {line.product_id: line for line in order.lines.all()}
        if set(quantities) - lines.keys():
            return error("La recepción incluye productos que no pertenecen a esta orden.")
        if any(count > lines[pid].quantity - lines[pid].received for pid, count in quantities.items()):
            return error("La cantidad recibida supera lo pendiente. Revisa la orden.", 409)
        products = list(Product.objects.select_for_update().filter(pk__in=quantities).order_by("pk"))
        if any(product.stock + quantities[product.pk] > 2147483647 for product in products):
            return error("La recepción supera el límite de existencias permitido.", 409)
        try:
            with transaction.atomic():
                receipt = PurchaseReceipt.objects.create(
                    order=order, received_by=request.user, reference=reference,
                    fingerprint=fingerprint, delivery_note=delivery_note,
                )
        except IntegrityError:
            return error("La referencia de esta recepción ya está en uso.", 409)
        movements, received_lines = [], []
        for product in products:
            quantity = quantities[product.pk]
            product.stock += quantity
            line = lines[product.pk]
            line.received += quantity
            received_lines.append(line)
            movements.append(StockMovement(
                product=product, actor=request.user, receipt=receipt,
                kind=StockMovement.Kind.RECEIPT, delta=quantity, balance=product.stock,
            ))
        Product.objects.bulk_update(products, ["stock"])
        PurchaseOrderLine.objects.bulk_update(received_lines, ["received"])
        StockMovement.objects.bulk_create(movements)
        order.status = PurchaseOrder.Status.RECEIVED if all(
            line.received == line.quantity for line in lines.values()
        ) else PurchaseOrder.Status.PARTIAL
        order.save(update_fields=["status"])
        return JsonResponse({"id": receipt.pk}, status=201)

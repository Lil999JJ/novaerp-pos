import hashlib
import json
from decimal import ROUND_HALF_UP
from uuid import UUID

from django.contrib.auth.models import User
from django.db import IntegrityError, transaction
from django.db.models import F, Sum
from django.http import JsonResponse

from .audit import record_audit
from .ledger import format_cents, receivable_balance
from .models import (
    AuditEvent, CustomerCollectionRefund, CustomerReceivable, Payment, Product,
    ReturnLine, ReturnPayment, Sale, SaleReturn, Shift, StockMovement,
)
from .views import CENT, ZERO, body, endpoint, error, money, object_id, sales_visible_to, string


def return_availability(sale):
    returned = {
        row["original_id"]: row["quantity"]
        for row in ReturnLine.objects.filter(sale_return__sale=sale)
        .values("original_id").annotate(quantity=Sum("quantity"))
    }
    refunded = {
        row["original_id"]: row["amount"]
        for row in ReturnPayment.objects.filter(sale_return__sale=sale)
        .values("original_id").annotate(amount=Sum("amount"))
    }
    return returned, refunded


def returnable_collections(account):
    return account.payments.annotate(refunded=Sum("refunds__amount_cents", default=0)).annotate(
        remaining=F("amount_cents") - F("refunded"),
    ).filter(remaining__gt=0)


def available_for_return(sale, can_refund):
    returned, refunded = return_availability(sale)
    credit = getattr(sale, "receivable", None)
    history = sale.returns.select_related("created_by").order_by("-id").values(
        "id", "reason", "subtotal", "tax", "total", "created_at", "shift_id",
        operator=F("created_by__username"),
    )[:50]
    return {
        "credit_balance": format_cents(receivable_balance(credit)) if credit else None,
        "collections": [
            {"id": row.pk, "method": row.method, "paid_on": row.paid_on, "remaining": format_cents(row.remaining)}
            for row in returnable_collections(credit).order_by("paid_on", "id")
        ] if credit and can_refund else [],
        "items": [{
            "id": line.id, "name": line.name, "quantity": line.quantity,
            "returned": returned.get(line.id, 0), "unit_price": line.unit_price, "tax": line.tax,
        } for line in sale.lines.order_by("id")],
        "payments": [{
            "id": payment.id, "method": payment.method,
            "pending": payment.pending and payment.amount > refunded.get(payment.id, ZERO),
            "original_reference": payment.reference,
            "remaining": ZERO if payment.pending else payment.amount - refunded.get(payment.id, ZERO),
            "voidable": payment.amount - refunded.get(payment.id, ZERO) if payment.pending else ZERO,
        } for payment in sale.payments.order_by("id")],
        "history": list(history),
    }


def return_items(rows):
    if not isinstance(rows, list) or not 1 <= len(rows) <= 100:
        raise ValueError("Productos inválidos")
    result = {}
    for row in rows:
        line_id = object_id(row["line_id"])
        quantity, restock = row["quantity"], row["restock"]
        if type(quantity) is not int or not 1 <= quantity <= 10000 or type(restock) is not bool or line_id in result:
            raise ValueError("Cantidad u opción de inventario inválida")
        result[line_id] = (quantity, restock)
    return result


def refund_payments(rows, *, original_checkout=True):
    if not isinstance(rows, list) or (original_checkout and len(rows) > 8):
        raise ValueError("Reembolsos inválidos")
    result = {}
    for row in rows:
        payment_id = object_id(row["payment_id"])
        amount = money(row["amount"])
        reference = string(row.get("reference", ""), 80)
        voided = row.get("voided", False)
        if (amount <= ZERO or payment_id in result or type(voided) is not bool
                or (voided and not original_checkout) or "\x00" in reference):
            raise ValueError("Importe de reembolso inválido")
        result[payment_id] = (amount, reference, voided)
    return result


def prorated_tax(line, previous, count):
    # Round the accumulated amount so returning a line in parts returns exactly its original tax.
    before = (line.tax * previous / line.quantity).quantize(CENT, rounding=ROUND_HALF_UP)
    after = (line.tax * (previous + count) / line.quantity).quantize(CENT, rounding=ROUND_HALF_UP)
    return after - before


@endpoint("GET")
def return_detail(request, sale_id, return_id):
    visible = sales_visible_to(request.user)
    if visible is None:
        return error("No tienes permiso para consultar esta venta.", 403)
    refund = SaleReturn.objects.filter(pk=return_id, sale_id=sale_id, sale__in=visible).select_related(
        "sale", "created_by",
    ).first()
    if refund is None:
        return error("No encontramos la devolución.", 404)
    collection_refunds = list(refund.collection_refunds.order_by("id").values(
        "amount_cents", "reference", method=F("payment__method"),
    ))
    refunded_cents = sum(row["amount_cents"] for row in collection_refunds)
    for row in collection_refunds:
        row["amount"] = format_cents(row.pop("amount_cents"))
    return JsonResponse({
        "id": refund.id, "sale_id": refund.sale_id, "shift_id": refund.shift_id,
        "created_at": refund.created_at, "operator": refund.created_by.get_username(),
        "customer_name": refund.sale.customer_name, "reason": refund.reason,
        "subtotal": refund.subtotal, "tax": refund.tax, "total": refund.total,
        "credit_reduction": format_cents(refund.credit_cents - refunded_cents),
        "collection_refunds": collection_refunds,
        "lines": list(refund.lines.order_by("id").values(
            "quantity", "tax", "restock", name=F("original__name"), unit_price=F("original__unit_price"),
        )),
        "payments": list(refund.payments.order_by("id").values(
            "amount", "reference", "voided", method=F("original__method"),
        )),
    })


@endpoint("GET", "POST")
def sale_returns(request, sale_id):
    visible = sales_visible_to(request.user)
    if visible is None:
        return error("No tienes permiso para consultar esta venta.", 403)
    can_refund = request.user.has_perms(("pos.view_sale", "pos.add_sale", "pos.add_salereturn"))
    if request.method == "GET":
        sale = visible.filter(pk=sale_id).first()
        if sale is None:
            return error("No encontramos la venta.", 404)
        return JsonResponse(available_for_return(sale, can_refund))
    if not can_refund:
        return error("No tienes permiso para registrar devoluciones.", 403)

    data = body(request)
    reference = UUID(str(data["reference"]))
    reason = string(data["reason"], 240)
    if not reason:
        return error("Escribe el motivo de la devolución.")
    items = return_items(data["items"])
    payments = refund_payments(data["payments"])
    collections = refund_payments(data.get("collection_refunds", []), original_checkout=False)
    signature = [
        sale_id, reason, sorted(items.items()),
        [(key, details if details[2] else details[:2]) for key, details in sorted(payments.items())],
    ]
    if collections:
        signature.append(sorted(collections.items()))
    fingerprint = hashlib.sha256(json.dumps(signature, default=str).encode()).hexdigest()

    with transaction.atomic():
        User.objects.select_for_update().get(pk=request.user.pk)
        previous = SaleReturn.objects.filter(reference=reference).first()
        if previous:
            if previous.created_by_id != request.user.id or previous.fingerprint != fingerprint:
                return error("Esta referencia ya se usó para otra devolución.", 409)
            return JsonResponse({"id": previous.id})
        shift = Shift.objects.select_for_update().filter(
            cashier=request.user, closed_at__isnull=True,
        ).first()
        if shift is None:
            return error("Abre un turno para registrar la devolución.", 409)
        sale = Sale.objects.select_for_update().filter(pk=sale_id).first()
        if sale is None:
            return error("No encontramos la venta.", 404)
        credit = CustomerReceivable.objects.select_for_update().filter(sale=sale).first()
        if credit and payments:
            return error("Usa los abonos del crédito para registrar el reembolso.")
        if collections and credit is None:
            return error("Esta venta no tiene abonos de crédito.")
        returned, refunded = return_availability(sale)
        originals = {line.id: line for line in sale.lines.filter(pk__in=items)}
        if len(originals) != len(items):
            return error("La devolución incluye productos ajenos a la venta.")
        original_payments = {payment.id: payment for payment in sale.payments.select_for_update().filter(
            pk__in=payments,
        ).order_by("id")}
        if len(original_payments) != len(payments):
            return error("El reembolso incluye un pago ajeno a la venta.")
        for payment_id, (amount, external_ref, voided) in payments.items():
            original = original_payments[payment_id]
            remaining = original.amount - refunded.get(payment_id, ZERO)
            if voided:
                if not original.pending or original.method not in (Payment.Method.DEPOSIT, Payment.Method.TRANSFER):
                    return error("Solo se pueden anular depósitos o transferencias pendientes.", 409)
                if remaining != original.amount or amount != remaining or external_ref:
                    return error("Para anular el pago usa el pendiente completo, sin referencia de reembolso.", 409)
                continue
            if original.pending or amount > remaining:
                return error("El reembolso supera el saldo disponible de un pago confirmado.", 409)
            if original.method != Payment.Method.CASH and not external_ref:
                return error("Escribe la referencia del reembolso procesado fuera de NovaERP.")

        subtotal, tax, lines = ZERO, ZERO, []
        for line_id, (quantity, restock) in sorted(items.items()):
            original = originals[line_id]
            already_returned = returned.get(line_id, 0)
            if quantity + already_returned > original.quantity:
                return error(f"La cantidad supera lo pendiente de devolver de {original.name}.", 409)
            line_tax = prorated_tax(original, already_returned, quantity)
            subtotal += original.unit_price * quantity
            tax += line_tax
            lines.append(ReturnLine(original=original, quantity=quantity, tax=line_tax, restock=restock))
        total = money(subtotal + tax)
        has_void = any(voided for _, _, voided in payments.values())
        if has_void:
            if any(items.get(line.id, (0, False))[0] + returned.get(line.id, 0) != line.quantity
                   for line in sale.lines.all()):
                return error("Para anular un pago pendiente, devuelve todas las unidades que queden en la venta.", 409)
        credit_cents = int(total * 100) if credit else 0
        collection_refunds = []
        if credit:
            required_cents = max(0, credit_cents - receivable_balance(credit))
            if sum(int(amount * 100) for amount, _, _ in collections.values()) != required_cents:
                return error(f"El reembolso de abonos debe sumar RD$ {format_cents(required_cents)}.", 409)
            if collections:
                eligible = {row.pk: row for row in returnable_collections(credit).filter(pk__in=collections)}
                for payment_id, (amount, external_ref, _) in collections.items():
                    payment = eligible.get(payment_id)
                    cents = int(amount * 100)
                    if payment is None or cents > payment.remaining:
                        return error("Revisa el importe disponible en los abonos de esta venta.", 409)
                    if payment.method != Payment.Method.CASH and not external_ref:
                        return error("Escribe la referencia del reembolso procesado fuera de NovaERP.")
                    collection_refunds.append(CustomerCollectionRefund(
                        payment=payment, amount_cents=cents, reference=external_ref,
                    ))
        if not credit and sum(amount for amount, _, _ in payments.values()) != total:
            return error(f"Los reembolsos y anulaciones deben sumar RD$ {total}.")

        restocked = {}
        for line in lines:
            if line.restock:
                product_id = line.original.product_id
                restocked[product_id] = restocked.get(product_id, 0) + line.quantity
        products = list(Product.objects.select_for_update().filter(pk__in=restocked).order_by("id"))
        if any(product.stock + restocked[product.id] > 2147483647 for product in products):
            return error("La devolución supera el límite de existencias.", 409)
        try:
            with transaction.atomic():
                refund = SaleReturn.objects.create(
                    sale=sale, shift=shift, created_by=request.user, reason=reason,
                    reference=reference, fingerprint=fingerprint, subtotal=subtotal, tax=tax, total=total,
                    credit_cents=credit_cents,
                )
                ReturnPayment.objects.bulk_create([
                    ReturnPayment(
                        sale_return=refund, original_id=payment_id, amount=amount, reference=external_ref,
                        voided=voided,
                    ) for payment_id, (amount, external_ref, voided) in payments.items()
                ])
                for entry in collection_refunds:
                    entry.sale_return = refund
                CustomerCollectionRefund.objects.bulk_create(collection_refunds)
        except IntegrityError:
            return error("La referencia de la devolución o del reembolso ya está en uso.", 409)
        product_map = {product.id: product for product in products}
        for line in lines:
            line.sale_return = refund
        ReturnLine.objects.bulk_create(lines)
        movements = []
        for line in lines:
            if line.restock:
                product = product_map[line.original.product_id]
                product.stock += line.quantity
                movements.append(StockMovement(
                    product=product, actor=request.user, kind=StockMovement.Kind.RETURN,
                    delta=line.quantity, balance=product.stock, return_line=line,
                ))
        Product.objects.bulk_update(products, ["stock"])
        StockMovement.objects.bulk_create(movements)
        action = AuditEvent.Action.PAYMENT_VOIDED if has_void else AuditEvent.Action.SALE_RETURNED
        record_audit(action, request.user, sale.pk, f"Venta #{sale.pk}", f"Comprobante #{refund.pk} · RD$ {total:.2f}")
        return JsonResponse({"id": refund.id}, status=201)

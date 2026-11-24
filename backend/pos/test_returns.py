from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

from django.contrib.auth.models import Permission, User
from django.test import TestCase
from django.utils import timezone

from .models import AuditEvent, Payment, Product, Sale, SaleReturn, Shift, StockMovement


class SaleReturnTests(TestCase):
    def setUp(self):
        self.cashier = User.objects.create_user("caja-ventas")
        self.supervisor = User.objects.create_user("supervisor")
        self.grant(self.cashier, "add_sale")
        self.grant(self.supervisor, "add_sale", "view_sale", "add_salereturn", "view_stockmovement")
        self.client.force_login(self.cashier)
        self.product = Product.objects.create(sku="RET-001", name="Producto", price="100.00", stock=3)

    def grant(self, user, *permissions):
        user.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="pos", codename__in=permissions,
        ))

    def post(self, path, data):
        return self.client.post(path, data, content_type="application/json")

    def sell(self, quantity, payments):
        self.assertEqual(self.post("/api/shift/", {"action": "open", "amount": "0"}).status_code, 200)
        response = self.post("/api/sales/", {
            "reference": str(uuid4()), "items": [{"product": self.product.id, "quantity": quantity}],
            "payments": payments,
        })
        self.assertEqual(response.status_code, 201, response.json())
        return Sale.objects.get(pk=response.json()["sale"]["id"])

    def payload(self, sale, quantity, payment, amount, restock=True, reference=""):
        return {
            "reference": str(uuid4()), "reason": "Devolución de prueba",
            "items": [{"line_id": sale.lines.get().id, "quantity": quantity, "restock": restock}],
            "payments": [{"payment_id": payment.id, "amount": amount, "reference": reference}],
        }

    def test_partial_return_respects_permissions_preserves_sale_and_updates_new_shift(self):
        sale = self.sell(2, [{"method": "cash", "amount": "200"}])
        path = f"/api/sales/{sale.id}/returns/"
        payload = self.payload(sale, 1, sale.payments.get(), "100")
        self.assertEqual(self.post(path, payload).status_code, 403)
        self.client.force_login(self.supervisor)
        self.assertEqual(self.post(path, payload).status_code, 409)
        self.assertEqual(self.post("/api/shift/", {"action": "open", "amount": "200"}).status_code, 200)
        response = self.post(path, payload)
        self.assertEqual(response.status_code, 201, response.json())
        self.assertEqual(self.post(path, payload).json(), response.json())
        self.assertEqual(self.post(path, {**payload, "reason": "Otra razón"}).status_code, 409)
        self.assertEqual(SaleReturn.objects.count(), 1)
        event = AuditEvent.objects.get()
        self.assertEqual(event.action, AuditEvent.Action.SALE_RETURNED)
        self.assertEqual(event.actor_username, self.supervisor.username)
        self.assertIn(f"Comprobante #{response.json()['id']}", event.detail)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 2)
        movement = StockMovement.objects.get(kind="return")
        self.assertEqual((movement.delta, movement.balance, movement.actor), (1, 2, self.supervisor))
        original = self.client.get(f"/api/sales/{sale.id}/").json()["sale"]
        self.assertEqual(Decimal(original["total"]), Decimal("200"))
        active = self.client.get("/api/shift/").json()["shift"]
        self.assertEqual(Decimal(active["expected_cash"]), Decimal("100"))
        self.assertEqual(Decimal(active["refunded_cash"]), Decimal("100"))
        closing = self.post("/api/shift/", {"action": "close", "amount": "100", "shift_id": active["id"]})
        self.assertEqual(Decimal(closing.json()["shift"]["difference"]), Decimal("0"))
        report = self.client.get("/api/reports/sales/").json()["totals"]
        self.assertEqual(Decimal(report["refunded"]), Decimal("100"))
        self.assertEqual(Decimal(report["net_sales"]), Decimal("100"))
        Sale.objects.filter(pk=sale.id).update(created_at=sale.created_at - timedelta(days=1))
        today = timezone.localdate().isoformat()
        refund_day = self.client.get("/api/reports/sales/", {"start": today, "end": today}).json()["totals"]
        self.assertEqual(refund_day["count"], 0)
        self.assertEqual(Decimal(refund_day["net_sales"]), Decimal("-100"))
        history = self.client.get(path).json()
        self.assertEqual(history["items"][0]["returned"], 1)
        self.assertEqual(history["history"][0]["operator"], self.supervisor.username)
        self.assertEqual(self.client.get(f'{path}{response.json()["id"]}/').json()["lines"][0]["restock"], True)
        other = User.objects.create_user("otra-caja")
        self.grant(other, "add_sale")
        self.client.force_login(other)
        self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.get(f'{path}{response.json()["id"]}/').status_code, 404)
        self.assertEqual(SaleReturn.objects.get().shift.cashier, self.supervisor)
        self.assertNotEqual(sale.shift_id, SaleReturn.objects.get().shift_id)

    def test_partial_rounding_reconciles_all_tax_when_last_unit_is_returned(self):
        Product.objects.filter(pk=self.product.pk).update(price="0.02", tax_rate="18.00")
        sale = self.sell(3, [{"method": "cash", "amount": "0.07"}])
        path = f"/api/sales/{sale.id}/returns/"
        self.client.force_login(self.supervisor)
        self.assertEqual(self.post("/api/shift/", {"action": "open", "amount": "1"}).status_code, 200)
        payment = sale.payments.get()
        for amount in ("0.02", "0.03", "0.02"):
            response = self.post(path, self.payload(sale, 1, payment, amount, restock=False))
            self.assertEqual(response.status_code, 201, response.json())
        self.assertEqual(sum(sale.returns.values_list("tax", flat=True)), sale.tax)
        self.assertEqual(sum(sale.returns.values_list("total", flat=True)), sale.total)
        self.assertEqual(self.post(path, self.payload(sale, 1, payment, "0.01")).status_code, 409)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 0)
        self.assertFalse(StockMovement.objects.filter(kind="return").exists())

    def test_pending_payment_and_missing_external_reference_cannot_be_refunded(self):
        sale = self.sell(1, [{"method": "transfer", "amount": "100", "reference": "CAJA-1"}])
        payment = sale.payments.get()
        self.client.force_login(self.supervisor)
        self.assertEqual(self.post("/api/shift/", {"action": "open", "amount": "0"}).status_code, 200)
        path = f"/api/sales/{sale.id}/returns/"
        self.assertEqual(self.post(path, self.payload(sale, 1, payment, "100")).status_code, 409)
        Payment.objects.filter(pk=payment.pk).update(pending=False)
        self.assertEqual(self.post(path, self.payload(sale, 1, payment, "100")).status_code, 400)
        self.assertEqual(self.post(path, self.payload(sale, 1, payment, "101", reference="DEV-1")).status_code, 409)
        result = self.post(path, self.payload(sale, 1, payment, "100", reference="DEV-1"))
        self.assertEqual(result.status_code, 201, result.json())
        self.assertEqual(SaleReturn.objects.get().payments.get().reference, "DEV-1")
        self.assertEqual(Decimal(self.client.get("/api/shift/").json()["shift"]["expected_cash"]), Decimal("0"))
        self.assertEqual(Shift.objects.filter(cashier=self.supervisor, closed_at__isnull=True).count(), 1)

    def test_mixed_refund_records_each_method_and_uses_only_cash_for_the_drawer(self):
        sale = self.sell(1, [
            {"method": "cash", "amount": "40"},
            {"method": "card", "amount": "60", "reference": "TERMINAL-01"},
        ])
        cash, card = sale.payments.order_by("id")
        self.client.force_login(self.supervisor)
        self.assertEqual(self.post("/api/shift/", {"action": "open", "amount": "50"}).status_code, 200)
        path = f"/api/sales/{sale.id}/returns/"
        data = self.payload(sale, 1, cash, "40")
        data["payments"].append({"payment_id": card.id, "amount": "60", "reference": "REV-01"})
        result = self.post(path, data)
        self.assertEqual(result.status_code, 201, result.json())
        shift = self.client.get("/api/shift/").json()["shift"]
        self.assertEqual(Decimal(shift["refunded_total"]), Decimal("100"))
        self.assertEqual(Decimal(shift["expected_cash"]), Decimal("10"))
        self.assertEqual(Decimal(shift["payment_totals"][1]["refunded"]), Decimal("60"))

    def test_voiding_pending_transfer_keeps_original_close_and_blocks_reconciliation(self):
        sale = self.sell(2, [{"method": "transfer", "amount": "200", "reference": "PEND-01"}])
        payment = sale.payments.get()
        original_close = self.post("/api/shift/", {
            "action": "close", "amount": "0", "shift_id": sale.shift_id,
        }).json()["shift"]
        self.client.force_login(self.supervisor)
        self.grant(self.supervisor, "view_paymentreconciliation", "add_paymentreconciliation")
        self.assertEqual(self.post("/api/shift/", {"action": "open", "amount": "25"}).status_code, 200)
        path = f"/api/sales/{sale.id}/returns/"
        partial = self.payload(sale, 1, payment, "100")
        partial["payments"][0]["voided"] = True
        self.assertEqual(self.post(path, partial).status_code, 409)
        payload = self.payload(sale, 2, payment, "200")
        payload["payments"][0]["voided"] = True
        response = self.post(path, payload)
        self.assertEqual(response.status_code, 201, response.json())
        self.assertEqual(self.post(path, payload).json(), response.json())
        self.assertEqual(SaleReturn.objects.count(), 1)
        self.assertEqual(self.client.get("/api/reconciliation/").json()["payments"], [])
        self.assertEqual(AuditEvent.objects.get().action, AuditEvent.Action.PAYMENT_VOIDED)
        queue = self.client.get("/api/reconciliation/", {"status": "voided"}).json()["payments"]
        self.assertEqual(queue[0]["voided_return"], response.json()["id"])
        confirm = self.post(f"/api/reconciliation/{payment.id}/", {
            "amount": "200", "bank_account": "Principal", "bank_reference": "BANK-01",
        })
        self.assertEqual(confirm.status_code, 409)
        shift = self.client.get("/api/shift/").json()["shift"]
        self.assertEqual(Decimal(shift["expected_cash"]), Decimal("25"))
        self.assertEqual(Decimal(shift["refunded_total"]), Decimal("0"))
        self.assertEqual(Decimal(shift["voided_total"]), Decimal("200"))
        report = self.client.get("/api/reports/sales/").json()["totals"]
        self.assertEqual(Decimal(report["pending"]), Decimal("0"))
        self.assertEqual(Decimal(report["voided"]), Decimal("200"))
        self.assertEqual(Decimal(report["net_sales"]), Decimal("0"))
        self.client.force_login(self.cashier)
        self.assertEqual(self.client.get("/api/shift/").json()["last_closed"], original_close)

    def test_voiding_mixed_sale_only_records_actual_cash_refund(self):
        sale = self.sell(1, [
            {"method": "deposit", "amount": "60", "reference": "PEND-02"},
            {"method": "cash", "amount": "40"},
        ])
        deposit, cash = sale.payments.order_by("id")
        self.client.force_login(self.supervisor)
        self.assertEqual(self.post("/api/shift/", {"action": "open", "amount": "90"}).status_code, 200)
        path = f"/api/sales/{sale.id}/returns/"
        data = self.payload(sale, 1, cash, "40")
        data["payments"].append({"payment_id": deposit.id, "amount": "60", "voided": True})
        result = self.post(path, data)
        self.assertEqual(result.status_code, 201, result.json())
        shift = self.client.get("/api/shift/").json()["shift"]
        self.assertEqual(Decimal(shift["expected_cash"]), Decimal("50"))
        self.assertEqual(Decimal(shift["refunded_total"]), Decimal("40"))
        self.assertEqual(Decimal(shift["voided_total"]), Decimal("60"))

from datetime import timedelta
from decimal import Decimal
from io import StringIO
from uuid import uuid4

from django.contrib.auth.models import Group, User
from django.core.management import call_command
from django.test import Client, TestCase
from django.utils import timezone


class OperationalDayTests(TestCase):
    password = "Jornada!Prueba1375"

    def setUp(self):
        call_command("setup_roles", stdout=StringIO())

    def sign_in(self, username, group):
        user = User.objects.create_user(username, password=self.password)
        user.groups.add(Group.objects.get(name=group))
        client = Client(enforce_csrf_checks=True)
        csrf = self.get(client, "/api/session/")["csrf"]
        session = client.post("/api/login/", {"username": username, "password": self.password},
                              content_type="application/json", HTTP_X_CSRFTOKEN=csrf)
        self.assertEqual(session.status_code, 200, session.json())
        return client

    def get(self, client, path, params=None):
        response = client.get(path, params or {})
        self.assertEqual(response.status_code, 200, (path, response.content))
        return response.json()

    def post(self, client, path, payload, status=200):
        csrf = self.get(client, "/api/session/")["csrf"]
        response = client.post(path, payload, content_type="application/json", HTTP_X_CSRFTOKEN=csrf)
        self.assertEqual(response.status_code, status, (path, response.content))
        return response.json()

    def test_purchase_through_close_reconciles_stock_cash_sales_and_audit(self):
        buyer = self.sign_in("compras-dia", "Compras")
        inventory = self.sign_in("inventario-dia", "Inventario")
        cashier = self.sign_in("caja-dia", "Caja")
        supervisor = self.sign_in("supervision-dia", "Supervisión")
        finance = self.sign_in("finanzas-dia", "Finanzas")
        auditor = self.sign_in("auditoria-dia", "Auditoría")

        product_id = self.post(inventory, "/api/products/", {
            "name": "Café de prueba", "sku": "PILOTO-01", "stock": 2, "price": "100", "tax_rate": "18",
        }, 201)["id"]
        supplier_id = self.post(buyer, "/api/suppliers/", {"name": "Proveedor de prueba"}, 201)["supplier"]["id"]
        order_id = self.post(buyer, "/api/purchases/", {
            "supplier_id": supplier_id, "items": [{"product": product_id, "quantity": 10, "unit_cost": "60"}],
        }, 201)["id"]
        order_path = f"/api/purchases/{order_id}/"
        for quantity, expected_status in ((4, "partial"), (6, "received")):
            payload = {"reference": str(uuid4()), "items": [{"product": product_id, "quantity": quantity}]}
            if quantity == 4:
                self.post(buyer, order_path + "receive/", payload, 403)
            first = self.post(inventory, order_path + "receive/", payload, 201)
            self.assertEqual(self.post(inventory, order_path + "receive/", payload), first)
            self.assertEqual(self.get(buyer, order_path)["order"]["status"], expected_status)

        shift_id = self.post(cashier, "/api/shift/", {"action": "open", "amount": "500"})["shift"]["id"]
        mixed_payload = {"reference": str(uuid4()), "items": [{"product": product_id, "quantity": 2}], "payments": [
            {"method": "cash", "amount": "118", "cash_received": "150"},
            {"method": "transfer", "amount": "118", "reference": "PILOTO-TRANSFER"},
        ]}
        mixed = self.post(cashier, "/api/sales/", mixed_payload, 201)["sale"]
        self.assertEqual(self.post(cashier, "/api/sales/", mixed_payload)["sale"], mixed)
        self.assertEqual(mixed["payments"][0]["cash_change"], "32.00")
        self.assertTrue(mixed["payments"][1]["pending"])

        customer_id = self.post(cashier, "/api/customers/", {"name": "Cliente de prueba"}, 201)["customer"]["id"]
        quote_id = self.post(cashier, "/api/quotes/", {
            "customer_id": customer_id, "expires_on": (timezone.localdate() + timedelta(days=1)).isoformat(),
            "items": [{"product": product_id, "quantity": 1}],
        }, 201)["quote"]["id"]
        card = self.post(cashier, "/api/sales/", {"reference": str(uuid4()), "quote_id": quote_id, "payments": [
            {"method": "card", "amount": "118", "reference": "PILOTO-TARJETA"},
        ]}, 201)["sale"]
        self.assertEqual(card["quote_id"], quote_id)
        self.assertEqual(card["customer_name"], "Cliente de prueba")
        deposit = self.post(cashier, "/api/sales/", {
            "reference": str(uuid4()), "items": [{"product": product_id, "quantity": 1}],
            "payments": [{"method": "deposit", "amount": "118", "reference": "PILOTO-DEPOSITO"}],
        }, 201)["sale"]

        for direction, amount in (("in", "40"), ("out", "15")):
            self.post(cashier, "/api/shift/movements/", {
                "shift_id": shift_id, "reference": str(uuid4()), "direction": direction, "amount": amount,
                "reason": "Movimiento de prueba",
            }, 201)
        closing = self.post(cashier, "/api/shift/", {
            "action": "close", "shift_id": shift_id, "amount": "643",
        })["shift"]
        self.assertEqual(Decimal(closing["expected_cash"]), Decimal("643"))
        self.assertEqual(Decimal(closing["difference"]), Decimal("0"))
        self.assertEqual(len(closing["cash_movements"]), 2)
        breakdown = {row["method"]: row for row in closing["payment_totals"]}
        self.assertEqual(Decimal(breakdown["transfer"]["pending"]), Decimal("118"))
        self.assertEqual(Decimal(breakdown["deposit"]["pending"]), Decimal("118"))

        pending = self.get(finance, "/api/reconciliation/", {"q": "PILOTO-TRANSFER"})["payments"]
        self.assertEqual(len(pending), 1)
        self.post(finance, f"/api/reconciliation/{pending[0]['id']}/", {
            "amount": "118", "bank_account": "Cuenta de prueba", "bank_reference": "PILOTO-BANK-01",
        }, 201)

        supervisor_shift = self.post(supervisor, "/api/shift/", {"action": "open", "amount": "200"})["shift"]["id"]
        for sale_id, method, voided in ((mixed["id"], "cash", False), (deposit["id"], "deposit", True)):
            path = f"/api/sales/{sale_id}/returns/"
            context = self.get(supervisor, path)
            payment = next(row for row in context["payments"] if row["method"] == method)
            payload = {"reference": str(uuid4()), "reason": "Validación del piloto",
                       "items": [{"line_id": context["items"][0]["id"], "quantity": 1, "restock": True}],
                       "payments": [{"payment_id": payment["id"], "amount": "118", "voided": voided}]}
            saved = self.post(supervisor, path, payload, 201)
            self.assertEqual(self.post(supervisor, path, payload), saved)
        self.assertEqual(self.get(finance, "/api/reconciliation/")["payments"], [])
        voided = self.get(finance, "/api/reconciliation/", {"status": "voided"})["payments"]
        self.assertEqual([row["sale_id"] for row in voided], [deposit["id"]])
        closed_supervisor = self.post(supervisor, "/api/shift/", {
            "action": "close", "shift_id": supervisor_shift, "amount": "82",
        })["shift"]
        self.assertEqual(Decimal(closed_supervisor["expected_cash"]), Decimal("82"))
        self.assertEqual(Decimal(closed_supervisor["difference"]), Decimal("0"))
        self.assertEqual(self.get(cashier, "/api/shift/")["last_closed"], closing)

        movement = self.get(inventory, f"/api/products/{product_id}/movements/")
        self.assertEqual(movement["stock"], 10)
        self.assertEqual([row["delta"] for row in reversed(movement["movements"])], [2, 4, 6, -2, -1, -1, 1, 1])
        totals = self.get(finance, "/api/reports/sales/")["totals"]
        self.assertEqual(totals["count"], 3)
        for key, expected in {"total": "472", "net_sales": "236", "confirmed": "354", "pending": "0",
                              "refunded": "118", "voided": "118"}.items():
            self.assertEqual(Decimal(totals[key]), Decimal(expected), key)
        events = self.get(auditor, "/api/audit/", {"actor": "supervision-dia"})["events"]
        self.assertEqual([row["action"] for row in events], ["payment_voided", "sale_returned"])

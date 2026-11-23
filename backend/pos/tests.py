import hashlib
import json
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

from django.contrib.auth.models import Permission, User
from django.test import Client, TestCase
from django.utils import timezone

from .models import Customer, Product, Quote, Sale


class CheckoutTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("caja", password="A-test-password-45")
        self.user.user_permissions.add(Permission.objects.get(
            content_type__app_label="pos", codename="add_sale",
        ))
        self.client.force_login(self.user)
        self.product = Product.objects.create(
            sku="A-1", name="Producto", price="100.00", tax_rate="18.00", stock=1,
        )
        self.client.post("/api/shift/", {"action": "open", "amount": "500"}, content_type="application/json")
        self.payload = {
            "reference": str(uuid4()),
            "items": [{"product": self.product.id, "quantity": 1}],
            "payments": [
                {"method": "cash", "amount": "50"},
                {"method": "transfer", "amount": "68", "reference": "BANCO-01"},
            ],
        }

    def checkout(self):
        return self.client.post("/api/sales/", self.payload, content_type="application/json")

    def test_mixed_payment_is_atomic_and_retry_does_not_decrement_stock(self):
        first = self.checkout()
        self.assertEqual(first.status_code, 201)
        retry = self.checkout()
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(first.json(), retry.json())
        self.assertEqual(Sale.objects.count(), 1)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 0)
        self.assertTrue(Sale.objects.get().payments.get(method="transfer").pending)
        self.assertEqual(self.client.get("/api/shift/").json()["shift"]["expected_cash"], "550.00")
        self.payload["reference"] = str(uuid4())
        self.assertEqual(self.checkout().status_code, 409)

    def test_wrong_payment_does_not_change_stock(self):
        self.payload["payments"][1]["amount"] = "67"
        self.assertEqual(self.checkout().status_code, 400)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 1)
        self.assertFalse(Sale.objects.exists())

    def test_retry_rejects_changed_data(self):
        self.assertEqual(self.checkout().status_code, 201)
        self.payload["payments"][1]["reference"] = "BANCO-02"
        self.assertEqual(self.checkout().status_code, 409)

    def test_cash_change_is_saved_and_does_not_inflate_cash_shift(self):
        self.payload["payments"][0]["cash_received"] = "62.15"
        result = self.checkout()
        self.assertEqual(result.status_code, 201, result.json())
        sale = result.json()["sale"]
        self.assertEqual(sale["payments"][0]["cash_received"], "62.15")
        self.assertEqual(sale["payments"][0]["cash_change"], "12.15")
        self.assertIsNone(sale["payments"][1]["cash_change"])
        self.assertEqual(self.client.get("/api/shift/").json()["shift"]["expected_cash"], "550.00")
        self.assertEqual(self.client.get(f'/api/sales/{sale["id"]}/').json(), result.json())
        self.assertEqual(self.checkout().json(), result.json())
        self.payload["payments"][0]["cash_received"] = "63.00"
        self.assertEqual(self.checkout().status_code, 409)

    def test_invalid_cash_received_leaves_the_sale_and_inventory_untouched(self):
        self.payload["payments"][0]["cash_received"] = "49.99"
        self.assertEqual(self.checkout().status_code, 400)
        self.payload["payments"][0].pop("cash_received")
        self.payload["payments"][1]["cash_received"] = "68.00"
        self.assertEqual(self.checkout().status_code, 400)
        self.assertFalse(Sale.objects.exists())
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 1)

    def test_payment_without_cash_received_keeps_the_legacy_fingerprint(self):
        self.assertEqual(self.checkout().status_code, 201)
        previous = [
            [(self.product.id, 1)],
            [("cash", "50.00", ""), ("transfer", "68.00", "BANCO-01")],
        ]
        fingerprint = hashlib.sha256(json.dumps(previous).encode()).hexdigest()
        self.assertEqual(Sale.objects.get().fingerprint, fingerprint)

    def test_cashier_cannot_create_products(self):
        response = self.client.post("/api/products/", {}, content_type="application/json")
        self.assertEqual(response.status_code, 403)

    def test_ticket_preserves_original_sale_and_applies_history_permissions(self):
        response = self.checkout()
        self.assertEqual(response.status_code, 201)
        ticket = response.json()
        path = f'/api/sales/{ticket["sale"]["id"]}/'
        self.product.name = "Nombre nuevo"
        self.product.price = "200.00"
        self.product.save(update_fields=["name", "price"])
        self.assertEqual(self.client.get(path).json(), ticket)

        other = User.objects.create_user("otra-caja")
        self.client.force_login(other)
        self.assertEqual(self.client.get(path).status_code, 403)
        other.user_permissions.add(Permission.objects.get(
            content_type__app_label="pos", codename="add_sale",
        ))
        self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.get("/api/sales/").json()["sales"], [])
        other.user_permissions.add(Permission.objects.get(
            content_type__app_label="pos", codename="view_sale",
        ))
        self.assertEqual(self.client.get(path).json(), ticket)

    def test_closing_breaks_down_cash_and_pending_transfer_and_is_retrievable(self):
        self.assertEqual(self.checkout().status_code, 201)
        current = self.client.get("/api/shift/").json()["shift"]
        close = self.client.post(
            "/api/shift/", {"action": "close", "amount": "540", "shift_id": current["id"]},
            content_type="application/json",
        )
        self.assertEqual(close.status_code, 200)
        summary = close.json()["shift"]
        self.assertEqual(summary["sale_count"], 1)
        self.assertEqual(Decimal(summary["sales_total"]), Decimal("118.00"))
        self.assertEqual(Decimal(summary["difference"]), Decimal("-10.00"))
        totals = {row["method"]: row for row in summary["payment_totals"]}
        self.assertEqual(Decimal(totals["cash"]["confirmed"]), Decimal("50.00"))
        self.assertEqual(Decimal(totals["transfer"]["confirmed"]), Decimal("0.00"))
        self.assertEqual(Decimal(totals["transfer"]["pending"]), Decimal("68.00"))
        self.assertEqual(self.client.get("/api/shift/").json(), {
            "shift": None, "last_closed": summary,
        })

    def test_stale_close_does_not_close_another_shift(self):
        current = self.client.get("/api/shift/").json()["shift"]
        response = self.client.post(
            "/api/shift/", {"action": "close", "amount": "500", "shift_id": current["id"] + 1},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.client.get("/api/shift/").json()["shift"]["id"], current["id"])

    def grant(self, *permissions):
        self.user.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="pos", codename__in=permissions,
        ))

    def test_customer_search_and_update_require_permissions(self):
        fields = {"name": "Cliente Demo", "document": "001-1234567-8", "email": "demo@example.com"}
        self.assertEqual(self.client.get("/api/customers/").status_code, 403)
        self.grant("add_customer", "view_customer")
        endpoint = "/api/customers/"
        created = self.client.post(endpoint, fields, content_type="application/json")
        self.assertEqual(created.status_code, 201)
        self.assertEqual(self.client.post(endpoint, fields, content_type="application/json").status_code, 409)
        customer = created.json()["customer"]
        self.assertEqual(customer["document"], "00112345678")
        found = self.client.get(endpoint, {"q": "001-123"}).json()["customers"]
        self.assertEqual(found, [customer])
        detail = f'{endpoint}{customer["id"]}/'
        self.assertEqual(self.client.post(detail, fields, content_type="application/json").status_code, 403)
        self.grant("change_customer")
        fields["name"] = "Cliente actualizado"
        changed = self.client.post(detail, fields, content_type="application/json")
        self.assertEqual(changed.json()["customer"]["name"], fields["name"])

    def test_quote_conversion_preserves_price_and_cannot_sell_twice(self):
        self.grant("view_customer", "add_quote", "view_quote")
        customer = Customer.objects.create(name="Cliente original")
        quote_response = self.client.post("/api/quotes/", {
            "customer_id": customer.id, "expires_on": timezone.localdate().isoformat(),
            "items": [{"product": self.product.id, "quantity": 1}],
        }, content_type="application/json")
        self.assertEqual(quote_response.status_code, 201)
        quote = quote_response.json()["quote"]
        self.assertEqual(quote["total"], "118.00")
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 1)
        Product.objects.filter(pk=self.product.id).update(price="300.00")
        Customer.objects.filter(pk=customer.id).update(name="Cliente actualizado")
        del self.payload["items"]
        self.payload["quote_id"] = quote["id"]
        sold = self.checkout()
        self.assertEqual(sold.status_code, 201)
        sale = sold.json()["sale"]
        self.assertEqual(sale["total"], "118.00")
        self.assertEqual(sale["customer_name"], "Cliente original")
        self.assertEqual(Sale.objects.get(pk=sale["id"]).customer_id, customer.id)
        self.assertEqual(self.checkout().json(), sold.json())
        self.payload["reference"] = str(uuid4())
        self.assertEqual(self.checkout().status_code, 409)
        self.assertEqual(Sale.objects.count(), 1)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 0)
        detail = self.client.get(f'/api/quotes/{quote["id"]}/').json()["quote"]
        self.assertEqual(detail["sale_id"], sale["id"])

    def test_quote_revalidates_stock_and_expiry_before_charging(self):
        self.grant("view_customer", "add_quote", "view_quote")
        customer = Customer.objects.create(name="Cliente Demo")
        today = timezone.localdate()
        quote_response = self.client.post("/api/quotes/", {
            "customer_id": customer.id, "expires_on": today.isoformat(),
            "items": [{"product": self.product.id, "quantity": 1}],
        }, content_type="application/json")
        self.assertEqual(quote_response.status_code, 201)
        del self.payload["items"]
        self.payload["quote_id"] = quote_response.json()["quote"]["id"]
        Product.objects.filter(pk=self.product.id).update(stock=0)
        self.assertEqual(self.checkout().status_code, 409)
        Product.objects.filter(pk=self.product.id).update(stock=1)
        Quote.objects.filter(pk=self.payload["quote_id"]).update(expires_on=today - timedelta(days=1))
        self.assertEqual(self.checkout().status_code, 409)
        self.assertFalse(Sale.objects.exists())

    def test_authentication_and_csrf_are_required(self):
        anonymous = Client(enforce_csrf_checks=True)
        self.assertEqual(anonymous.get("/api/products/").status_code, 401)
        self.assertEqual(anonymous.post("/api/login/", {}, content_type="application/json").status_code, 403)
        session = anonymous.get("/api/session/").json()
        response = anonymous.post(
            "/api/login/", {"username": "caja", "password": "A-test-password-45"},
            content_type="application/json", HTTP_X_CSRFTOKEN=session["csrf"],
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["user"]["name"], "caja")

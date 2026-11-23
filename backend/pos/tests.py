from uuid import uuid4

from django.contrib.auth.models import Permission, User
from django.test import Client, TestCase

from .models import Product, Sale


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

    def test_cashier_cannot_create_products(self):
        response = self.client.post("/api/products/", {}, content_type="application/json")
        self.assertEqual(response.status_code, 403)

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

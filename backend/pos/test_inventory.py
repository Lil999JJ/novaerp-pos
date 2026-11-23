from uuid import uuid4

from django.contrib.auth.models import Permission, User
from django.test import TestCase

from .models import Product, StockCount, StockMovement


class StockCountTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("inventario-prueba")
        self.client.force_login(self.user)
        self.product = Product.objects.create(name="Artículo", sku="COUNT-01", price="10.00", stock=8)
        self.path = f"/api/products/{self.product.pk}/counts/"
        self.movements = f"/api/products/{self.product.pk}/movements/"

    def grant(self, *permissions):
        self.user.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="pos", codename__in=permissions,
        ))

    def payload(self, counted):
        snapshot = self.client.get(self.movements).json()
        return {
            "reference": str(uuid4()), "expected_stock": snapshot["stock"],
            "expected_movement_id": snapshot["last_movement_id"],
            "counted_stock": counted, "reason": "Conteo de estante",
        }

    def register(self, payload):
        return self.client.post(self.path, payload, content_type="application/json")

    def review(self, count_id, action="apply"):
        return self.client.post(
            f"{self.path}{count_id}/", {"action": action}, content_type="application/json",
        )

    def test_count_and_review_require_permissions_and_adjust_once(self):
        self.assertEqual(self.client.get(self.path).status_code, 403)
        self.grant("view_stockmovement", "view_stockcount")
        data = self.payload(0)
        self.assertEqual(self.register(data).status_code, 403)
        self.grant("add_stockcount")
        self.assertEqual(self.register({**data, "counted_stock": -1}).status_code, 400)
        result = self.register(data)
        self.assertEqual(result.status_code, 201, result.json())
        count_id = result.json()["id"]
        self.assertEqual(self.register(data).json(), result.json())
        self.assertEqual(self.register({**data, "counted_stock": 2}).status_code, 409)
        self.assertEqual(self.review(count_id).status_code, 403)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 8)
        self.assertFalse(StockMovement.objects.exists())

        supervisor = User.objects.create_user("supervisor-prueba")
        supervisor.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="pos", codename__in=["view_stockcount", "change_stockcount", "view_stockmovement"],
        ))
        self.client.force_login(supervisor)
        self.assertEqual(self.review(count_id).status_code, 200)
        self.assertEqual(self.review(count_id).status_code, 200)
        self.assertEqual(self.review(count_id, "reject").status_code, 409)
        self.assertEqual(StockMovement.objects.count(), 1)
        history = self.client.get(self.movements).json()
        self.assertEqual(history["stock"], 0)
        movement = history["movements"][0]
        self.assertEqual((movement["kind"], movement["delta"], movement["stock_count_id"]), (
            "adjustment", -8, count_id,
        ))
        self.assertEqual(movement["actor__username"], supervisor.username)
        self.assertEqual(StockCount.objects.get(pk=count_id).created_by, self.user)

    def test_equal_and_rejected_counts_leave_inventory_intact(self):
        self.grant("view_stockmovement", "view_stockcount", "add_stockcount", "change_stockcount")
        matched = self.register(self.payload(8)).json()["id"]
        pending = self.register(self.payload(9)).json()["id"]
        self.assertEqual(self.review(matched).status_code, 409)
        self.assertEqual(self.review(pending, "reject").status_code, 200)
        self.assertEqual(self.review(pending, "reject").status_code, 200)
        self.assertEqual(self.review(pending).status_code, 409)
        self.assertEqual(self.client.get(self.movements).json()["stock"], 8)
        self.assertFalse(StockMovement.objects.exists())
        states = {entry["id"]: entry["status"] for entry in self.client.get(self.path).json()["counts"]}
        self.assertEqual(states, {matched: "matched", pending: "rejected"})

    def test_any_new_movement_invalidates_count_even_if_balance_returns_to_original(self):
        self.grant("view_stockmovement", "view_stockcount", "add_stockcount", "change_stockcount")
        original = self.payload(10)
        pending = self.register(original).json()["id"]
        for target in (7, 8):
            another = self.register(self.payload(target)).json()["id"]
            self.assertEqual(self.review(another).status_code, 200)
        self.assertEqual(self.register({**original, "reference": str(uuid4())}).status_code, 409)
        self.assertEqual(self.review(pending).status_code, 409)
        self.assertEqual(StockCount.objects.get(pk=pending).status, StockCount.Status.STALE)
        self.assertEqual(self.client.get(self.movements).json()["stock"], 8)
        self.assertEqual(StockMovement.objects.count(), 2)

    def test_sale_after_count_keeps_the_sale_and_blocks_the_old_adjustment(self):
        self.grant("view_stockmovement", "view_stockcount", "add_stockcount", "change_stockcount", "add_sale")
        pending = self.register(self.payload(9)).json()["id"]
        shift = self.client.post(
            "/api/shift/", {"action": "open", "amount": "0"}, content_type="application/json",
        )
        self.assertEqual(shift.status_code, 200)
        sale = self.client.post("/api/sales/", {
            "reference": str(uuid4()), "items": [{"product": self.product.pk, "quantity": 1}],
            "payments": [{"method": "cash", "amount": "10.00"}],
        }, content_type="application/json")
        self.assertEqual(sale.status_code, 201, sale.json())
        self.assertEqual(self.review(pending).status_code, 409)
        history = self.client.get(self.movements).json()
        self.assertEqual(history["stock"], 7)
        self.assertEqual(len(history["movements"]), 1)
        self.assertEqual(history["movements"][0]["sale_id"], sale.json()["sale"]["id"])

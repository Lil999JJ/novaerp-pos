import csv
from io import StringIO
from uuid import uuid4

from django.contrib.auth.models import Permission, User
from django.test import TestCase

from .models import AuditEvent, Product, StockCount, StockMovement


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

    def import_products(self, content, action="preview"):
        return self.client.post("/api/products/import/", {"csv": content, "action": action}, content_type="application/json")

    def test_product_csv_previews_before_import_and_records_opening_stock(self):
        content = "\ufeffsku;nombre;codigo_barras;precio;itbis;stock\r\nB-01;Batería;00123;130,50;18;4\r\nC-01;Cargador;;70,00;;\r\n"
        self.assertEqual(self.import_products(content).status_code, 403)
        self.grant("add_product")
        preview = self.import_products(content)
        self.assertEqual(preview.status_code, 200, preview.json())
        self.assertEqual(preview.json()["errors"], [])
        self.assertEqual(preview.json()["products"][0]["price"], "130.50")
        self.assertEqual(Product.objects.count(), 1)
        self.assertFalse(StockMovement.objects.exists())

        saved = self.import_products(content, "commit")
        self.assertEqual(saved.status_code, 201, saved.json())
        self.assertEqual(saved.json()["imported"], 2)
        product = Product.objects.get(sku="B-01")
        self.assertEqual(product.barcode, "00123")
        self.assertEqual(product.stock, 4)
        movement = StockMovement.objects.get()
        self.assertEqual((movement.product, movement.actor, movement.kind), (product, self.user, StockMovement.Kind.OPENING))
        self.assertEqual((movement.delta, movement.balance), (4, 4))
        self.assertEqual(self.import_products(content, "commit").status_code, 409)
        self.assertEqual(Product.objects.count(), 3)

    def test_product_csv_rejects_invalid_or_conflicting_batches_as_a_unit(self):
        self.grant("add_product")
        header = "sku,nombre,precio\n"
        invalid = header + 'A-01,"Artículo, nuevo",100\nA-01,Repetido,90\nB-01,Precio incorrecto,abc\n'
        preview = self.import_products(invalid).json()
        self.assertEqual([row["line"] for row in preview["errors"]], [3, 4])
        self.assertEqual(preview["products"][0]["name"], "Artículo, nuevo")
        self.assertEqual(self.import_products(invalid, "commit").status_code, 409)
        self.assertEqual(self.import_products(header + 'A-01,"Sin cierre,100').status_code, 400)
        self.assertEqual(Product.objects.count(), 1)

        valid = header + "A-01,Primero,100\nB-01,Segundo,90\n"
        self.assertEqual(self.import_products(valid).json()["errors"], [])
        Product.objects.create(sku="B-01", name="Otro registro", price="20", active=False)
        self.assertEqual(self.import_products(valid, "commit").status_code, 409)
        self.assertFalse(Product.objects.filter(sku="A-01").exists())

    def test_inventory_report_filters_and_downloads_all_matching_rows(self):
        path = "/api/reports/inventory/"
        self.assertEqual(self.client.get(path).status_code, 403)
        self.assertEqual(self.client.get(path, {"format": "csv"}).status_code, 403)
        self.grant("view_stockmovement")
        item = Product.objects.create(sku="=MODELO", name="Batería", barcode="001234", price="10", stock=2)
        empty = Product.objects.create(sku="ZERO", name="Sin saldo", price="10", stock=0)
        archived = Product.objects.create(sku="PAST", name="Archivado", price="10", stock=0, active=False)
        Product.objects.bulk_create([
            Product(sku=f"LOW-{index}", name=f"Bajo {index}", price="10", stock=2) for index in range(50)
        ])
        low = {"status": "low", "low": "2"}
        result = self.client.get(path, low).json()
        self.assertTrue(result["has_next"])
        self.assertEqual(result["count"], 51)
        self.assertEqual(len(result["products"]), 50)
        self.assertEqual(len(self.client.get(path, low | {"page": 2}).json()["products"]), 1)
        self.assertEqual(len(self.client.get(path, low | {"format": "print"}).json()["products"]), 51)
        found = self.client.get(path, low | {"q": "001234"}).json()["products"]
        self.assertEqual([(row["id"], row["status"]) for row in found], [(item.pk, "low")])
        self.assertEqual([row["id"] for row in self.client.get(path, {"status": "out"}).json()["products"]], [empty.pk])
        self.assertEqual([row["id"] for row in self.client.get(path, {"status": "inactive"}).json()["products"]], [archived.pk])
        self.assertEqual(self.client.get(path, {"low": "-1"}).status_code, 400)
        response = self.client.get(path, low | {"format": "csv", "page": 2})
        self.assertIn("attachment", response["Content-Disposition"])
        rows = list(csv.reader(StringIO(b"".join(response.streaming_content).decode("utf-8-sig"))))
        self.assertEqual(len(rows), 52)
        self.assertIn(["'=MODELO", "Batería", "001234", "2", "Bajo stock"], rows)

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
        event = AuditEvent.objects.get()
        self.assertEqual(event.action, AuditEvent.Action.STOCK_ADJUSTED)
        self.assertEqual(event.actor_username, supervisor.username)
        self.assertEqual(event.subject_id, self.product.pk)
        self.assertIn("Existencias de 8 a 0", event.detail)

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

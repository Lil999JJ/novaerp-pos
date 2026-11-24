from uuid import uuid4

from django.contrib.auth.models import Permission, User
from django.test import TestCase

from .models import Product, PurchaseOrder, PurchaseReceipt, StockMovement, Supplier


class PurchasingTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("compras-prueba")
        self.client.force_login(self.user)
        self.supplier = Supplier.objects.create(name="Proveedor inicial")
        self.product = Product.objects.create(sku="TEST-001", name="Producto inicial", price="100.00", stock=2)

    def grant(self, *permissions):
        self.user.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="pos", codename__in=permissions,
        ))

    def post(self, path, payload):
        return self.client.post(path, payload, content_type="application/json")

    def create_order(self, quantity=5):
        response = self.post("/api/purchases/", {
            "supplier_id": self.supplier.pk,
            "items": [{"product": self.product.pk, "quantity": quantity, "unit_cost": "40.25"}],
        })
        self.assertEqual(response.status_code, 201, response.json())
        return response.json()["id"]

    def receive(self, order_id, quantity, reference=None):
        return self.post(f"/api/purchases/{order_id}/receive/", {
            "reference": str(reference or uuid4()), "delivery_note": "ENTREGA-01",
            "items": [{"product": self.product.pk, "quantity": quantity}],
        })

    def test_order_keeps_stock_and_partial_receipt_and_retry_are_recorded_once(self):
        self.grant("view_supplier", "add_purchaseorder", "view_purchaseorder", "add_purchasereceipt")
        order_id = self.create_order()
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 2)
        self.assertFalse(StockMovement.objects.exists())
        self.supplier.name = "Proveedor renombrado"
        self.supplier.save(update_fields=["name"])

        reference = uuid4()
        first = self.receive(order_id, 2, reference)
        self.assertEqual(first.status_code, 201, first.json())
        replay = self.receive(order_id, 2, reference)
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.json(), first.json())
        self.assertEqual(self.receive(order_id, 1, reference).status_code, 409)
        self.assertEqual(self.receive(order_id, 4).status_code, 409)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 4)
        self.assertEqual(PurchaseReceipt.objects.count(), 1)

        detail_path = f"/api/purchases/{order_id}/"
        partial = self.client.get(detail_path).json()["order"]
        self.assertEqual(partial["status"], PurchaseOrder.Status.PARTIAL)
        self.assertEqual(partial["supplier_name"], "Proveedor inicial")
        self.assertEqual(partial["total"], "201.25")
        self.assertEqual(partial["lines"][0]["received"], 2)
        self.assertEqual(partial["receipts"][0]["items"], [{"product_id": self.product.pk, "quantity": 2}])
        self.assertEqual(partial["receipts"][0]["received_by"], self.user.username)

        self.assertEqual(self.receive(order_id, 3).status_code, 201)
        complete = self.client.get(detail_path).json()["order"]
        self.assertEqual(complete["status"], PurchaseOrder.Status.RECEIVED)
        self.assertEqual(complete["lines"][0]["received"], 5)
        self.assertEqual(self.receive(order_id, 1).status_code, 409)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 7)

    def test_purchase_and_receiving_require_distinct_permissions(self):
        self.assertEqual(self.client.get("/api/suppliers/").status_code, 403)
        self.assertEqual(self.client.get("/api/purchases/").status_code, 403)
        self.assertEqual(self.client.get(f"/api/products/{self.product.pk}/movements/").status_code, 403)
        self.grant("view_supplier", "add_purchaseorder", "view_purchaseorder")
        order_id = self.create_order()
        self.assertEqual(self.receive(order_id, 1).status_code, 403)
        self.assertFalse(PurchaseReceipt.objects.exists())

    def test_invoice_reference_is_unique_per_supplier_and_can_be_added_after_receipt(self):
        self.grant("view_supplier", "add_purchaseorder", "view_purchaseorder", "add_purchasereceipt")
        payload = {"supplier_id": self.supplier.pk,
                   "items": [{"product": self.product.pk, "quantity": 1, "unit_cost": "40.25"}]}
        first = self.post("/api/purchases/", {**payload, "supplier_invoice_number": "  ｆ-001  "})
        self.assertEqual(first.status_code, 201, first.json())
        first_id = first.json()["id"]
        self.assertEqual(self.client.get(f"/api/purchases/{first_id}/").json()["order"]["supplier_invoice_number"], "F-001")
        self.assertEqual(self.post("/api/purchases/", {**payload, "supplier_invoice_number": "f-001"}).status_code, 409)
        other = Supplier.objects.create(name="Otro proveedor")
        self.assertEqual(self.post("/api/purchases/", {**payload, "supplier_id": other.pk,
                                                       "supplier_invoice_number": "F-001"}).status_code, 201)

        target = self.create_order(1)
        another = self.create_order(1)
        self.assertEqual(self.receive(target, 1).status_code, 201)
        path = f"/api/purchases/{target}/invoice/"
        self.assertEqual(self.post(path, {"supplier_invoice_number": "F-001"}).status_code, 409)
        self.assertEqual(PurchaseOrder.objects.get(pk=target).supplier_invoice_number, "")
        for submitted in ("F-002", "f-002"):
            attached = self.post(path, {"supplier_invoice_number": submitted})
            self.assertEqual(attached.json(), {"supplier_invoice_number": "F-002"})
        self.assertEqual(self.post(path, {"supplier_invoice_number": "F-003"}).status_code, 409)
        self.assertEqual(self.post(f"/api/purchases/{another}/invoice/", {"supplier_invoice_number": "F-002"}).status_code, 409)
        self.assertEqual(PurchaseOrder.objects.count(), 4)
        details = self.client.get(f"/api/purchases/{target}/").json()["order"]
        self.assertEqual((details["supplier_invoice_number"], details["status"]), ("F-002", "received"))
        self.assertEqual(PurchaseReceipt.objects.count(), 1)
        self.assertEqual(StockMovement.objects.count(), 1)

    def test_supplier_document_is_normalized_and_duplicates_are_rejected(self):
        self.grant("view_supplier", "add_supplier", "change_supplier")
        data = {"name": "Proveedor de prueba", "document": "101-23456-7", "email": "proveedor@example.com"}
        supplier = self.post("/api/suppliers/", data)
        self.assertEqual(supplier.status_code, 201, supplier.json())
        created = supplier.json()["supplier"]
        self.assertEqual(created["document"], "101234567")
        self.assertEqual(self.post("/api/suppliers/", data).status_code, 409)
        match = self.client.get("/api/suppliers/", {"q": "101-23"}).json()["suppliers"]
        self.assertEqual(match, [created])
        data["name"] = "Proveedor revisado"
        changed = self.post(f'/api/suppliers/{created["id"]}/', data)
        self.assertEqual(changed.json()["supplier"]["name"], data["name"])

    def test_movement_history_matches_opening_receipt_and_sale(self):
        self.grant(
            "add_product", "view_supplier", "add_purchaseorder", "view_purchaseorder",
            "add_purchasereceipt", "view_stockmovement", "add_sale",
        )
        product_response = self.post("/api/products/", {
            "sku": "TEST-002", "name": "Nuevo producto", "stock": 3, "price": "100.00",
        })
        self.assertEqual(product_response.status_code, 201, product_response.json())
        self.product = Product.objects.get(pk=product_response.json()["id"])
        order_id = self.create_order(2)
        receipt = self.receive(order_id, 2)
        self.assertEqual(receipt.status_code, 201, receipt.json())
        self.assertEqual(self.post("/api/shift/", {"action": "open", "amount": "0"}).status_code, 200)
        payload = {
            "reference": str(uuid4()), "items": [{"product": self.product.pk, "quantity": 1}],
            "payments": [{"method": "cash", "amount": "100.00"}],
        }
        sold = self.post("/api/sales/", payload)
        self.assertEqual(sold.status_code, 201, sold.json())
        self.assertEqual(self.post("/api/sales/", payload).status_code, 200)
        history = self.client.get(f"/api/products/{self.product.pk}/movements/").json()["movements"]
        self.assertEqual([(row["kind"], row["delta"], row["balance"]) for row in history], [
            ("sale", -1, 4), ("receipt", 2, 5), ("opening", 3, 3),
        ])
        self.assertEqual(history[0]["sale_id"], sold.json()["sale"]["id"])
        self.assertEqual(history[1]["receipt_id"], receipt.json()["id"])
        self.assertEqual(history[1]["order_id"], order_id)
        self.assertEqual(history[1]["actor__username"], self.user.username)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, history[0]["balance"])

import json
from unittest.mock import patch

from django.contrib.auth.models import Permission, User
from django.core.cache import cache
from django.test import Client, TestCase, override_settings

from .gemini import CONNECT_TIMEOUT, RESPONSE_TIMEOUT, ExtractionError
from .invoice_draft import MAX_BYTES, request_gemini
from .models import Product, PurchaseOrder, StockMovement, Supplier


@override_settings(GEMINI_API_KEY="mock-credential", NOVAERP_GEMINI_MODEL="gemini-3.5-flash")
class InvoiceDraftTests(TestCase):
    path = "/api/purchases/invoice-draft/"

    def setUp(self):
        self.user = User.objects.create_user("compras-ia")
        self.client.force_login(self.user)
        cache.delete(f"invoice-ai:{self.user.pk}")

    def allow_purchases(self):
        self.user.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="pos", codename__in=("add_purchaseorder", "view_supplier"),
        ))

    @patch("pos.invoice_draft.request_gemini")
    def test_checks_permissions_format_csrf_and_file_size(self, provider):
        self.assertEqual(self.client.post(self.path, b"%PDF-", content_type="application/pdf").status_code, 403)
        self.allow_purchases()
        guarded = Client(enforce_csrf_checks=True)
        guarded.force_login(self.user)
        self.assertEqual(guarded.post(self.path, b"%PDF-", content_type="application/pdf").status_code, 403)
        with override_settings(GEMINI_API_KEY=""):
            self.assertEqual(self.client.post(self.path, b"%PDF-", content_type="application/pdf").status_code, 503)
        self.assertEqual(self.client.post(self.path, b"not a PDF", content_type="application/pdf").status_code, 415)
        self.assertEqual(self.client.post(self.path, b"%PDF-" + b" " * MAX_BYTES,
                                          content_type="application/pdf").status_code, 413)
        provider.assert_not_called()

    @patch("pos.invoice_draft.request_gemini")
    def test_returns_revisable_draft_and_does_not_create_order_or_move_stock(self, provider):
        self.allow_purchases()
        supplier = Supplier.objects.create(name="Proveedor de prueba", document="123456789")
        provider.return_value = {
            "supplier_name": "Proveedor escrito", "supplier_document": "123-45678-9", "invoice_number": "F-001",
            "currency": "dop", "lines": [
                {"description": "Café", "code": "CAF-01", "quantity": "2", "unit_cost": "103.25"},
                {"description": "Dudoso", "code": "", "quantity": "3.5", "unit_cost": "1e2"},
            ],
        }
        pdf = b"%PDF-" + b" " * 80_000
        response = self.client.post(self.path, pdf, content_type="application/pdf")
        self.assertEqual(response.status_code, 200, response.json())
        provider.assert_called_once_with(pdf, "application/pdf")
        draft = response.json()["draft"]
        self.assertEqual(draft["supplier"]["id"], supplier.pk)
        self.assertEqual(draft["supplier_document"], "123456789")
        self.assertEqual(draft["currency"], "DOP")
        self.assertEqual(draft["lines"][0]["unit_cost"], "103.25")
        self.assertEqual(draft["lines"][1]["unit_cost"], "")
        self.assertIsNone(draft["lines"][1]["quantity"])
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertFalse(PurchaseOrder.objects.exists())
        self.assertFalse(StockMovement.objects.exists())

    @patch("pos.invoice_draft.request_gemini")
    def test_catalog_matches_flag_ambiguity_and_require_permission_to_create(self, provider):
        self.allow_purchases()
        supplier = Supplier.objects.create(name="Proveedor ficticio", document="123456789")
        coffee = Product.objects.create(sku="CAF-01", barcode="100001", name="Café", price="170")
        archived = Product.objects.create(sku="RET-01", name="Archivado", price="150", active=False)
        duplicate_code = Product.objects.create(sku="OTRO", barcode="CAF-01", name="Otro café", price="160")
        provider.return_value = {
            "supplier_document": supplier.document, "currency": "DOP",
            "lines": [{"description": "Artículo", "code": code, "quantity": "2", "unit_cost": "80"}
                      for code in ("100001", "CAF-01", "RET-01", "NUEVO", "")],
        }
        draft = self.client.post(self.path, b"%PDF-test", content_type="application/pdf").json()["draft"]
        self.assertEqual([[item["id"] for item in row["catalog_matches"]] for row in draft["lines"]],
                         [[coffee.pk], [coffee.pk, duplicate_code.pk], [archived.pk], [], []])
        self.assertFalse(draft["lines"][2]["catalog_matches"][0]["active"])
        self.assertEqual(Product.objects.count(), 3)

        payload = {"sku": "NUEVO", "name": "Artículo", "price": "120", "tax_rate": "18", "stock": 0}
        self.assertEqual(self.client.post("/api/products/", payload, content_type="application/json").status_code, 403)
        self.user.user_permissions.add(Permission.objects.get(content_type__app_label="pos", codename="add_product"))
        response = self.client.post("/api/products/", payload, content_type="application/json")
        self.assertEqual(response.status_code, 201, response.json())
        product = response.json()["product"]
        self.assertEqual((product["price"], product["stock"]), ("120.00", 0))
        self.assertEqual(self.client.post("/api/products/", payload, content_type="application/json").status_code, 409)
        order = self.client.post("/api/purchases/", {
            "supplier_id": supplier.pk, "items": [{"product": product["id"], "quantity": 2, "unit_cost": "80"}],
        }, content_type="application/json")
        self.assertEqual(order.status_code, 201, order.json())
        self.assertEqual(PurchaseOrder.objects.get().lines.get().unit_cost, 80)
        self.assertFalse(StockMovement.objects.exists())

    @patch("pos.gemini.http.client.HTTPSConnection")
    def test_provider_sends_the_binary_and_authenticates_with_a_header(self, connect):
        connection = connect.return_value
        response = connection.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps({"candidates": [{"finishReason": "STOP", "content": {
            "parts": [{"text": '{"lines": []}'}],
        }}]}).encode()
        self.assertEqual(request_gemini(b"%PDF-", "application/pdf"), {"lines": []})
        method, path, payload, headers = connection.request.call_args.args
        self.assertEqual(method, "POST")
        self.assertEqual(path, "/v1beta/models/gemini-3.5-flash:generateContent")
        self.assertEqual(headers["x-goog-api-key"], "mock-credential")
        self.assertIn(b"inlineData", payload)
        self.assertNotIn(b"mock-credential", payload)
        self.assertEqual(json.loads(payload)["generationConfig"]["thinkingConfig"], {"thinkingLevel": "minimal"})
        connect.assert_called_once_with("generativelanguage.googleapis.com", timeout=CONNECT_TIMEOUT)
        connection.connect.assert_called_once()
        connection.sock.settimeout.assert_called_once_with(RESPONSE_TIMEOUT)
        connection.close.assert_called_once()

    @override_settings(NOVAERP_GEMINI_MODEL="gemini-3.5-flash-lite")
    @patch("pos.gemini.http.client.HTTPSConnection")
    def test_response_timeout_is_logged_without_payload_and_releases_connection(self, connect):
        connection = connect.return_value
        connection.getresponse.side_effect = TimeoutError
        with self.assertLogs("pos.gemini", level="WARNING") as logs:
            with self.assertRaises(ExtractionError) as failure:
                request_gemini(b"%PDF-private-example", "application/pdf")
        self.assertEqual(failure.exception.status, 504)
        self.assertIn("response headers for gemini-3.5-flash-lite", logs.output[0])
        self.assertNotIn("private-example", logs.output[0])
        self.assertNotIn("mock-credential", logs.output[0])
        connection.close.assert_called_once()

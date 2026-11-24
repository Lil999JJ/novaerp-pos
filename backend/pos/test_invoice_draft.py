import json
from unittest.mock import patch

from django.contrib.auth.models import Permission, User
from django.core.cache import cache
from django.test import Client, TestCase, override_settings

from .invoice_draft import MAX_BYTES, request_gemini
from .models import PurchaseOrder, StockMovement, Supplier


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
        self.assertEqual(draft["currency"], "DOP")
        self.assertEqual(draft["lines"][0]["unit_cost"], "103.25")
        self.assertEqual(draft["lines"][1]["unit_cost"], "")
        self.assertIsNone(draft["lines"][1]["quantity"])
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertFalse(PurchaseOrder.objects.exists())
        self.assertFalse(StockMovement.objects.exists())

    @patch("pos.invoice_draft.http.client.HTTPSConnection")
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
        connection.close.assert_called_once()

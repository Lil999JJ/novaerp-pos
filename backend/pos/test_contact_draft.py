from unittest.mock import patch

from django.contrib.auth.models import Permission, User
from django.core.cache import cache
from django.test import Client, TestCase, override_settings

from .models import Customer, Supplier


@override_settings(GEMINI_API_KEY="mock-credential")
class ContactDraftTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("registro-asistido")
        self.client.force_login(self.user)
        cache.delete(f"invoice-ai:{self.user.pk}")

    def allow(self, model):
        self.user.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="pos", codename__in=(f"view_{model}", f"add_{model}"),
        ))

    def post(self, path, data, client=None):
        return (client or self.client).post(path, data, content_type="application/json")

    @patch("pos.contact_draft.structured_extract")
    def test_customer_draft_requires_access_and_csrf_and_stays_read_only(self, extract):
        path = "/api/customers/draft/"
        data = {"text": "Empresa Ejemplo\nRNC 123-45678-9\ncorreo contacto@example.test"}
        self.assertEqual(self.post(path, data).status_code, 403)
        self.allow("customer")
        guarded = Client(enforce_csrf_checks=True)
        guarded.force_login(self.user)
        self.assertEqual(self.post(path, data, guarded).status_code, 403)
        self.assertEqual(self.post("/api/suppliers/draft/", data).status_code, 403)
        self.assertEqual(self.post(path, {"text": "X" * 2001}).status_code, 400)
        extract.assert_not_called()
        extract.return_value = {"name": "Empresa Ejemplo", "document": "123456789",
                                "email": "contacto@example.test", "phone": "809-555-0101"}
        response = self.post(path, data)
        self.assertEqual(response.status_code, 200, response.json())
        self.assertEqual(response["Cache-Control"], "no-store")
        result = response.json()
        self.assertEqual(result["draft"], {"name": "Empresa Ejemplo", "document": "123456789",
                                           "email": "contacto@example.test", "phone": ""})
        self.assertIsNone(result["existing"])
        self.assertFalse(Customer.objects.exists())
        saved = self.post("/api/customers/", result["draft"])
        self.assertEqual(saved.status_code, 201, saved.json())
        self.assertEqual(self.post(path, data).json()["existing"]["id"], saved.json()["customer"]["id"])
        self.assertEqual(self.post("/api/customers/", {**result["draft"], "document": "123-45678-9"}).status_code, 409)

    @patch("pos.contact_draft.structured_extract")
    def test_supplier_draft_matches_in_its_own_directory(self, extract):
        self.allow("supplier")
        Customer.objects.create(name="Cliente", document="00112345678")
        supplier = Supplier.objects.create(name="Proveedor existente", document="00112345678")
        data = {"text": "Proveedor de prueba, 001-1234567-8"}
        extract.return_value = {"name": "Proveedor de prueba", "document": "001-1234567-8"}
        result = self.post("/api/suppliers/draft/", data)
        self.assertEqual(result.status_code, 200, result.json())
        self.assertEqual(result.json()["existing"]["name"], supplier.name)
        self.assertEqual(Supplier.objects.count(), 1)
        extract.return_value = {"name": "Un nombre inventado", "document": "000000000"}
        self.assertEqual(self.post("/api/suppliers/draft/", data).status_code, 422)

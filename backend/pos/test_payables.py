from datetime import timedelta
from io import StringIO
from uuid import uuid4

from django.contrib.auth.models import Group, User
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone

from .models import AuditEvent, Payment, PurchaseOrder, StockMovement, Supplier, SupplierPayable


class PayableTests(TestCase):
    path = "/api/payables/"

    @classmethod
    def setUpTestData(cls):
        call_command("setup_roles", stdout=StringIO())
        cls.finance = User.objects.create_user("finanzas-cpp")
        cls.finance.groups.add(Group.objects.get(name="Finanzas"))
        cls.auditor = User.objects.create_user("auditor-cpp")
        cls.auditor.groups.add(Group.objects.get(name="Auditoría"))
        supplier = Supplier.objects.create(name="Proveedor de prueba")
        cls.order = PurchaseOrder.objects.create(supplier=supplier, supplier_name=supplier.name,
                                                 supplier_invoice_number="CP-001", created_by=cls.finance, total="25")
        cls.unlinked = PurchaseOrder.objects.create(supplier=supplier, supplier_name=supplier.name,
                                                    created_by=cls.finance, total="20")

    def post(self, path, payload):
        return self.client.post(path, payload, content_type="application/json")

    def test_register_and_pay_balance_exactly_with_authorized_roles(self):
        date = timezone.localdate()
        payload = {"order_id": self.order.pk, "amount": "0.30", "due_on": (date - timedelta(days=1)).isoformat()}
        self.assertEqual(self.client.get(self.path).status_code, 401)
        self.client.force_login(self.auditor)
        self.assertEqual(self.post(self.path, payload).status_code, 403)
        self.assertEqual(self.client.get(self.path + "orders/").status_code, 403)
        self.client.force_login(self.finance)
        eligible = self.client.get(self.path + "orders/", {"q": "cp-001"}).json()["orders"]
        self.assertEqual([row["id"] for row in eligible], [self.order.pk])
        self.assertEqual(self.post(self.path, {**payload, "order_id": self.unlinked.pk}).status_code, 409)

        created = self.post(self.path, payload)
        self.assertEqual(created.status_code, 201, created.json())
        self.assertEqual(self.post(self.path, payload).json(), created.json())
        self.assertEqual(self.post(self.path, {**payload, "amount": "1"}).status_code, 409)
        payable_id = created.json()["id"]
        detail_path = self.path + f"{payable_id}/"
        self.assertEqual(self.client.get(self.path + "orders/").json()["orders"], [])
        overdue = self.client.get(self.path, {"status": "overdue", "q": f"#{self.order.pk}"}).json()["payables"]
        self.assertEqual([row["id"] for row in overdue], [payable_id])

        payment = {"request_id": str(uuid4()), "amount": "0.10", "method": "transfer",
                   "reference": "ABONO-01", "paid_on": date.isoformat()}
        self.client.force_login(self.auditor)
        self.assertEqual(self.client.get(detail_path).status_code, 200)
        self.assertEqual(self.post(detail_path, payment).status_code, 403)
        self.client.force_login(self.finance)
        self.assertEqual(self.post(detail_path, {**payment, "reference": ""}).status_code, 400)
        first = self.post(detail_path, payment)
        self.assertEqual(first.status_code, 201, first.json())
        self.assertEqual(self.post(detail_path, payment).json(), first.json())
        self.assertEqual(self.post(detail_path, {**payment, "amount": "0.20"}).status_code, 409)
        self.assertEqual(self.client.get(detail_path).json()["payable"]["balance"], "0.20")
        self.assertEqual(self.post(detail_path, {**payment, "request_id": str(uuid4()), "amount": "0.21"}).status_code, 409)
        second = {**payment, "request_id": str(uuid4()), "amount": "0.20", "method": "cash", "reference": ""}
        self.assertEqual(self.post(detail_path, second).status_code, 201)
        settled = self.client.get(self.path, {"status": "settled"}).json()["payables"]
        self.assertEqual([(row["id"], row["balance"]) for row in settled], [(payable_id, "0.00")])
        self.assertEqual(len(self.client.get(detail_path).json()["payable"]["payments"]), 2)
        self.assertEqual(AuditEvent.objects.count(), 3)
        self.assertEqual(SupplierPayable.objects.count(), 1)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(StockMovement.objects.exists())

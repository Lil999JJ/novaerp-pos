from decimal import Decimal
from io import StringIO
from uuid import uuid4

from django.contrib.auth.models import Group, User
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone

from .models import Product, PurchaseOrder, Shift, Supplier, SupplierPayable


class DashboardTests(TestCase):
    path = "/api/dashboard/"

    @classmethod
    def setUpTestData(cls):
        call_command("setup_roles", stdout=StringIO())
        cls.cashier = User.objects.create_user("dashboard-caja")
        cls.cashier.groups.add(Group.objects.get(name="Caja"))
        cls.supervisor = User.objects.create_user("dashboard-supervision")
        cls.supervisor.groups.add(Group.objects.get(name="Supervisión"))
        cls.cashier_shift = Shift.objects.create(cashier=cls.cashier, opening_cash="240.00")
        cls.supervisor_shift = Shift.objects.create(cashier=cls.supervisor, opening_cash="500.00")
        cls.product = Product.objects.create(sku="DASH-1", name="Café", price="100", stock=5)
        Product.objects.create(sku="DASH-2", name="Agua", price="25", stock=0)
        Product.objects.create(sku="DASH-3", name="Archivado", price="25", stock=0, active=False)
        supplier = Supplier.objects.create(name="Proveedor dashboard")
        order = PurchaseOrder.objects.create(
            supplier=supplier, supplier_name=supplier.name, created_by=cls.supervisor,
            status=PurchaseOrder.Status.PARTIAL, total="40.00",
        )
        PurchaseOrder.objects.create(
            supplier=supplier, supplier_name=supplier.name, created_by=cls.supervisor,
            status=PurchaseOrder.Status.RECEIVED, total="100.00",
        )
        SupplierPayable.objects.create(order=order, created_by=cls.supervisor, due_on=timezone.localdate(), amount_cents=4000)

    def test_requires_session_and_limits_cashier_to_own_shift(self):
        self.assertEqual(self.client.get(self.path).status_code, 401)
        self.client.force_login(self.cashier)
        response = self.client.get(self.path)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        payload = response.json()
        self.assertEqual(set(payload), {"today", "updated_at", "cash"})
        self.assertEqual(payload["cash"]["id"], self.cashier_shift.pk)
        self.assertEqual(Decimal(payload["cash"]["expected_cash"]), Decimal("240"))

    def test_supervision_uses_dashboard_totals_for_authorized_modules(self):
        self.client.force_login(self.supervisor)
        response = self.client.post("/api/sales/", {
            "reference": str(uuid4()),
            "items": [{"product": self.product.pk, "quantity": 1}],
            "payments": [{"method": "transfer", "amount": "100.00", "reference": "DASH-TRANSFER"}],
        }, content_type="application/json")
        self.assertEqual(response.status_code, 201, response.json())
        payload = self.client.get(self.path).json()
        self.assertEqual(payload["cash"]["id"], self.supervisor_shift.pk)
        self.assertEqual(payload["sales"]["count"], 1)
        self.assertEqual(Decimal(payload["sales"]["net"]), Decimal("100"))
        self.assertEqual(len(payload["sales"]["week"]), 7)
        self.assertEqual(payload["sales"]["week"][-1]["date"], payload["today"])
        self.assertEqual((payload["inventory"]["out"], payload["inventory"]["low"]), (1, 1))
        self.assertEqual([row["sku"] for row in payload["inventory"]["attention"]], ["DASH-2", "DASH-1"])
        self.assertEqual(payload["purchases"], 1)
        self.assertEqual(payload["reconciliation"]["count"], 1)
        self.assertEqual(Decimal(payload["reconciliation"]["amount"]), Decimal("100"))
        self.assertEqual(payload["payables"], {"balance": "40.00", "overdue": "0.00", "overdue_count": 0})
        self.assertEqual(payload["receivables"]["balance"], "0.00")

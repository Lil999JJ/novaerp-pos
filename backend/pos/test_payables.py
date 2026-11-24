from datetime import timedelta
from io import StringIO
from uuid import uuid4

from django.contrib.auth.models import Group, User
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone

from .models import AuditEvent, Payment, Product, PurchaseOrder, PurchaseOrderLine, StockMovement, Supplier, SupplierPayable


class PayableTests(TestCase):
    path = "/api/payables/"

    @classmethod
    def setUpTestData(cls):
        call_command("setup_roles", stdout=StringIO())
        cls.finance = User.objects.create_user("finanzas-cpp")
        cls.finance.groups.add(Group.objects.get(name="Finanzas"))
        cls.auditor = User.objects.create_user("auditor-cpp")
        cls.auditor.groups.add(Group.objects.get(name="Auditoría"))
        cls.supervisor = User.objects.create_user("supervisor-cpp")
        cls.supervisor.groups.add(Group.objects.get(name="Supervisión"))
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

    def test_supplier_return_and_credit_reconcile_inventory_and_aging(self):
        today = timezone.localdate()
        product = Product.objects.create(sku="RET-PR", name="Producto recibido", price="20")
        PurchaseOrderLine.objects.create(order=self.order, product=product, name=product.name, quantity=4, unit_cost="10")
        purchase_path = f"/api/purchases/{self.order.pk}/"
        item = {"product": product.pk, "quantity": 2}
        self.client.force_login(self.supervisor)
        received = self.post(purchase_path + "receive/", {"reference": str(uuid4()), "items": [item]})
        self.assertEqual(received.status_code, 201, received.json())
        payload = {"reference": str(uuid4()), "reason": "Daño durante el envío", "items": [item]}
        self.client.force_login(self.auditor)
        self.assertEqual(self.post(purchase_path + "returns/", payload).status_code, 403)
        self.client.force_login(self.supervisor)
        self.assertEqual(self.post(purchase_path + "returns/", {
            **payload, "items": [{**item, "quantity": 3}],
        }).status_code, 409)
        Product.objects.filter(pk=product.pk).update(stock=1)
        self.assertEqual(self.post(purchase_path + "returns/", payload).status_code, 409)
        Product.objects.filter(pk=product.pk).update(stock=2)
        returned = self.post(purchase_path + "returns/", payload)
        self.assertEqual(returned.status_code, 201, returned.json())
        self.assertEqual(self.post(purchase_path + "returns/", payload).json(), returned.json())
        self.assertEqual(self.post(purchase_path + "returns/", {**payload, "reference": str(uuid4())}).status_code, 409)
        product.refresh_from_db()
        self.assertEqual(product.stock, 0)
        movement = StockMovement.objects.get(kind=StockMovement.Kind.SUPPLIER_OUT)
        self.assertEqual((movement.delta, movement.balance, movement.purchase_return_id), (-2, 0, returned.json()["id"]))
        detail = self.client.get(purchase_path).json()["order"]
        self.assertEqual((detail["lines"][0]["received"], detail["lines"][0]["returned"]), (2, 2))
        self.assertEqual(detail["supplier_returns"][0]["items"], [{"product_id": product.pk, "quantity": 2}])

        self.client.force_login(self.finance)
        created = self.post(self.path, {"order_id": self.order.pk, "amount": "50.50", "due_on": (today - timedelta(days=31)).isoformat()})
        account_path = self.path + f"{created.json()['id']}/"
        payment = {"request_id": str(uuid4()), "amount": "10.30", "method": "cash", "paid_on": today.isoformat()}
        self.assertEqual(self.post(account_path, payment).status_code, 201)
        credit = {"return_id": returned.json()["id"], "amount": "20.10", "reference": "nc-123"}
        self.client.force_login(self.auditor)
        self.assertEqual(self.post(account_path + "credits/", credit).status_code, 403)
        self.client.force_login(self.finance)
        self.assertEqual(self.post(account_path + "credits/", {**credit, "amount": "40.21"}).status_code, 409)
        posted = self.post(account_path + "credits/", credit)
        self.assertEqual(posted.status_code, 201, posted.json())
        self.assertEqual(self.post(account_path + "credits/", {**credit, "reference": "NC-123"}).json(), posted.json())
        self.assertEqual(self.post(account_path, {**payment, "amount": "20.11", "request_id": str(uuid4())}).status_code, 409)
        report = self.client.get(self.path, {"status": "31_60", "q": "CP-001"}).json()
        self.assertEqual(report["aging"]["buckets"]["31_60"], {"balance": "20.10", "count": 1})
        self.assertEqual(report["aging"]["total"], "20.10")
        self.assertEqual(self.client.get(self.path, {"status": "1_30"}).json()["payables"], [])
        detail = self.client.get(account_path).json()["payable"]
        self.assertEqual((detail["paid"], detail["credited"], detail["balance"]), ("10.30", "20.10", "20.10"))
        self.assertEqual(detail["credits"][0]["reference"], "NC-123")
        self.assertEqual(detail["creditable_returns"], [])
        self.assertEqual(AuditEvent.objects.filter(action=AuditEvent.Action.SUPPLIER_CREDIT).count(), 1)

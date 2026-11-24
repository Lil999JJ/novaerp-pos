from datetime import timedelta
from decimal import Decimal
from io import StringIO
from uuid import uuid4

from django.contrib.auth.models import Group, User
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone

from .models import Customer, CustomerCollectionRefund, CustomerReceivable, Payment, Product, SaleReturn


class ReceivableTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("setup_roles", stdout=StringIO())
        cls.supervisor = User.objects.create_user("supervisor-credito")
        cls.supervisor.groups.add(Group.objects.get(name="Supervisión"))
        cls.cashier = User.objects.create_user("caja-credito")
        cls.cashier.groups.add(Group.objects.get(name="Caja"))
        cls.finance = User.objects.create_user("finanzas-credito")
        cls.finance.groups.add(Group.objects.get(name="Finanzas"))
        cls.customer = Customer.objects.create(name="Cliente de prueba")
        cls.product = Product.objects.create(sku="CRED-1", name="Producto", price="100", tax_rate="18", stock=4)

    def post(self, path, payload):
        return self.client.post(path, payload, content_type="application/json")

    def test_credit_sale_reconciles_repayments_returns_report_and_cash_shift(self):
        today = timezone.localdate()
        due = (today + timedelta(days=15)).isoformat()
        sale_payload = {"reference": str(uuid4()), "credit_due_on": due, "customer_id": self.customer.pk,
                        "items": [{"product": self.product.pk, "quantity": 2}], "payments": []}
        self.client.force_login(self.cashier)
        self.assertEqual(self.post("/api/sales/", sale_payload).status_code, 403)
        self.assertEqual(self.client.get("/api/receivables/").status_code, 403)
        self.client.force_login(self.supervisor)
        shift = self.post("/api/shift/", {"action": "open", "amount": "500"}).json()["shift"]
        self.assertEqual(self.post("/api/sales/", {**sale_payload, "customer_id": None}).status_code, 400)
        created = self.post("/api/sales/", sale_payload)
        self.assertEqual(created.status_code, 201, created.json())
        self.assertEqual(self.post("/api/sales/", sale_payload).json(), created.json())
        sale = created.json()["sale"]
        self.assertEqual(sale["credit_due_on"], due)
        self.assertFalse(Payment.objects.exists())
        self.assertEqual(Decimal(self.client.get("/api/shift/").json()["shift"]["expected_cash"]), Decimal("500"))
        account = CustomerReceivable.objects.get()
        path = f"/api/receivables/{account.pk}/"
        cash = {"request_id": str(uuid4()), "amount": "40", "method": "cash", "paid_on": today.isoformat()}
        self.client.force_login(self.finance)
        self.assertEqual(self.post(path, cash).status_code, 409)
        transfer = {**cash, "method": "transfer", "amount": "20", "reference": "TRANSFER-01", "request_id": str(uuid4())}
        self.assertEqual(self.post(path, transfer).status_code, 201)
        self.client.force_login(self.supervisor)
        payment = self.post(path, cash)
        self.assertEqual(payment.status_code, 201, payment.json())
        self.assertEqual(self.post(path, cash).json(), payment.json())
        self.assertEqual(self.client.get(path).json()["account"]["balance"], "176.00")

        returns = f"/api/sales/{sale['id']}/returns/"
        item = self.client.get(returns).json()["items"][0]
        refund = {"reference": str(uuid4()), "reason": "Retorno de prueba", "payments": [],
                  "items": [{"line_id": item["id"], "quantity": 1, "restock": True}]}
        returned = self.post(returns, refund)
        self.assertEqual(returned.status_code, 201, returned.json())
        self.assertEqual(self.post(returns, refund).json(), returned.json())
        self.assertEqual(SaleReturn.objects.get().credit_cents, 11800)
        self.assertEqual(self.client.get(path).json()["account"]["balance"], "58.00")
        self.assertEqual(self.post(returns, {**refund, "reference": str(uuid4())}).status_code, 409)
        self.assertEqual(self.post(path, {**transfer, "amount": "58.01", "request_id": str(uuid4())}).status_code, 409)
        self.assertEqual(self.post(path, {**transfer, "amount": "58", "request_id": str(uuid4())}).status_code, 201)
        settled = self.client.get("/api/receivables/", {"status": "settled", "q": f"#{sale['id']}"}).json()["accounts"]
        self.assertEqual([(row["balance"], row["credited"], row["paid"]) for row in settled], [("0.00", "118.00", "118.00")])

        ordinary = self.post("/api/sales/", {"reference": str(uuid4()), "items": [{"product": self.product.pk, "quantity": 1}],
                                             "payments": [{"method": "card", "amount": "118", "reference": "TARJETA-01"}]})
        self.assertEqual(ordinary.status_code, 201)
        totals = self.client.get("/api/reports/sales/").json()["totals"]
        self.assertEqual(totals["count"], 2)
        for key, value in {"credit_sales": "236", "confirmed": "118", "total": "354", "net_sales": "236"}.items():
            self.assertEqual(Decimal(totals[key]), Decimal(value))
        closing = self.post("/api/shift/", {"action": "close", "amount": "540", "shift_id": shift["id"]}).json()["shift"]
        self.assertEqual(Decimal(closing["cash_collections"]), Decimal("40"))
        self.assertEqual(Decimal(closing["difference"]), Decimal("0"))
        self.assertEqual(self.post(path, cash).json(), payment.json())

    def test_credit_return_refunds_only_the_amount_above_the_open_balance(self):
        today = timezone.localdate().isoformat()
        self.client.force_login(self.supervisor)
        self.post("/api/shift/", {"action": "open", "amount": "500"})
        sale = self.post("/api/sales/", {
            "reference": str(uuid4()), "credit_due_on": today, "customer_id": self.customer.pk,
            "items": [{"product": self.product.pk, "quantity": 2}], "payments": [],
        }).json()["sale"]
        path = f"/api/receivables/{CustomerReceivable.objects.get().pk}/"
        cash = self.post(path, {"request_id": str(uuid4()), "amount": "40.25", "method": "cash", "paid_on": today}).json()["id"]
        transfer = self.post(path, {
            "request_id": str(uuid4()), "amount": "177", "method": "transfer", "paid_on": today, "reference": "ABONO-1",
        }).json()["id"]
        returns = f"/api/sales/{sale['id']}/returns/"
        availability = self.client.get(returns).json()
        self.assertEqual(availability["credit_balance"], "18.75")
        self.assertEqual({row["id"]: row["remaining"] for row in availability["collections"]}, {cash: "40.25", transfer: "177.00"})
        refund = {
            "reference": str(uuid4()), "reason": "Devolución de un artículo", "payments": [],
            "items": [{"line_id": availability["items"][0]["id"], "quantity": 1, "restock": True}],
            "collection_refunds": [{"payment_id": cash, "amount": "40.25"}, {"payment_id": transfer, "amount": "59"}],
        }
        self.assertEqual(self.post(returns, {**refund, "collection_refunds": []}).status_code, 409)
        self.assertEqual(self.post(returns, {**refund, "collection_refunds": [
            {"payment_id": cash, "amount": "99.25"},
        ]}).status_code, 409)
        self.assertEqual(self.post(returns, refund).status_code, 400)
        self.assertFalse(SaleReturn.objects.exists())
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 2)
        refund["collection_refunds"][1]["reference"] = "REEMBOLSO-1"
        self.client.force_login(self.finance)
        self.assertEqual(self.post(returns, refund).status_code, 403)
        self.client.force_login(self.supervisor)
        saved = self.post(returns, refund)
        self.assertEqual(saved.status_code, 201, saved.json())
        self.assertEqual(self.post(returns, refund).json(), saved.json())
        self.assertEqual(CustomerCollectionRefund.objects.count(), 2)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock, 3)

        document = self.client.get(f"{returns}{saved.json()['id']}/").json()
        self.assertEqual(document["credit_reduction"], "18.75")
        self.assertEqual({row["method"]: (row["amount"], row["reference"]) for row in document["collection_refunds"]},
                         {"cash": ("40.25", ""), "transfer": ("59.00", "REEMBOLSO-1")})
        account = self.client.get(path).json()["account"]
        self.assertEqual([account[key] for key in ("paid", "refunded", "credit_reduction", "balance")],
                         ["217.25", "99.25", "18.75", "0.00"])
        self.assertEqual({row["id"]: row["refunded"] for row in account["payments"]}, {cash: "40.25", transfer: "59.00"})
        self.assertEqual([(row["id"], row["remaining"]) for row in self.client.get(returns).json()["collections"]],
                         [(transfer, "118.00")])
        shift = self.client.get("/api/shift/").json()["shift"]
        self.assertEqual(Decimal(shift["expected_cash"]), Decimal("500"))
        self.assertEqual(Decimal(shift["refunded_cash"]), Decimal("40.25"))
        report = self.client.get("/api/reports/sales/").json()
        self.assertEqual(Decimal(report["totals"]["refunded"]), Decimal("99.25"))
        self.assertEqual(Decimal(report["totals"]["net_sales"]), Decimal("118"))

    def test_aging_uses_current_nonzero_balances_and_date_boundaries(self):
        today = timezone.localdate()
        self.client.force_login(self.supervisor)
        self.post("/api/shift/", {"action": "open", "amount": "0"})
        Product.objects.filter(pk=self.product.pk).update(stock=10)
        for days in (0, 1, 15, 30, 31, 60, 61, 90, 91):
            sale = self.post("/api/sales/", {
                "reference": str(uuid4()), "credit_due_on": today.isoformat(), "customer_id": self.customer.pk,
                "items": [{"product": self.product.pk, "quantity": 1}], "payments": [],
            })
            self.assertEqual(sale.status_code, 201, sale.json())
            account = CustomerReceivable.objects.get(sale_id=sale.json()["sale"]["id"])
            CustomerReceivable.objects.filter(pk=account.pk).update(due_on=today - timedelta(days=days))
        settled = CustomerReceivable.objects.get(due_on=today - timedelta(days=15))
        self.assertEqual(self.post(f"/api/receivables/{settled.pk}/", {
            "request_id": str(uuid4()), "amount": "118", "method": "cash", "paid_on": today.isoformat(),
        }).status_code, 201)
        result = self.client.get("/api/receivables/", {"status": "over_90", "q": self.customer.name}).json()
        self.assertEqual(len(result["accounts"]), 1)
        self.assertEqual(result["accounts"][0]["due_on"], (today - timedelta(days=91)).isoformat())
        self.assertEqual(result["aging"]["total"], "944.00")
        self.assertEqual(result["aging"]["buckets"], {
            "current": {"balance": "118.00", "count": 1},
            "1_30": {"balance": "236.00", "count": 2},
            "31_60": {"balance": "236.00", "count": 2},
            "61_90": {"balance": "236.00", "count": 2},
            "over_90": {"balance": "118.00", "count": 1},
        })

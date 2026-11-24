import csv
from datetime import datetime, timezone
from decimal import Decimal
from io import StringIO
from uuid import uuid4

from django.contrib.auth.models import Group, Permission, User
from django.core.management import call_command
from django.test import TestCase

from .models import AuditEvent, Payment, PaymentReconciliation, Sale, Shift


class FinanceTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("finanzas-prueba")
        self.client.force_login(self.user)
        self.shift = Shift.objects.create(cashier=self.user, opening_cash="250.00")
        self.sale, self.payment = self.create_sale()

    def grant(self, *permissions):
        self.user.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="pos", codename__in=permissions,
        ))

    def create_sale(self):
        sale = Sale.objects.create(
            shift=self.shift, reference=uuid4(), subtotal="100.00", tax="18.00", total="118.00",
        )
        Payment.objects.create(sale=sale, method="cash", amount="50.00")
        payment = Payment.objects.create(
            sale=sale, method="transfer", amount="68.00", reference="CAJA-001", pending=True,
        )
        return sale, payment

    def confirm(self, payment=None, **changes):
        payload = {"amount": "68.00", "bank_account": "Cuenta Principal", "bank_reference": "BANCO-01"}
        payload.update(changes)
        return self.client.post(
            f"/api/reconciliation/{(payment or self.payment).pk}/", payload, content_type="application/json",
        )

    def test_conciliation_checks_permission_amount_and_is_safe_to_retry(self):
        self.assertEqual(self.client.get("/api/reconciliation/").status_code, 403)
        self.assertEqual(self.client.get("/api/reports/sales/").status_code, 403)
        self.grant("view_paymentreconciliation")
        pending = self.client.get("/api/reconciliation/", {"q": f"#{self.sale.id}"}).json()["payments"]
        self.assertEqual([row["id"] for row in pending], [self.payment.id])
        self.assertEqual(self.confirm().status_code, 403)
        self.grant("add_paymentreconciliation", "view_sale")
        self.assertEqual(self.confirm(amount="67.99").status_code, 409)
        saved = self.confirm(bank_account="CUENTA  PRINCIPAL", bank_reference="banco- 01")
        self.assertEqual(saved.status_code, 201, saved.json())
        replay = self.confirm()
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.json(), saved.json())
        self.assertEqual(self.confirm(bank_reference="OTRA").status_code, 409)
        self.assertEqual(PaymentReconciliation.objects.count(), 1)
        event = AuditEvent.objects.get(action=AuditEvent.Action.PAYMENT_RECONCILED)
        self.assertEqual(event.actor_user_id, self.user.pk)
        self.assertEqual(self.client.get("/api/reconciliation/").json()["payments"], [])
        confirmed = self.client.get("/api/reconciliation/", {"status": "confirmed"}).json()["payments"][0]
        self.assertEqual(confirmed["confirmed_by"], self.user.username)
        self.assertEqual(confirmed["bank_reference"], "BANCO-01")
        detail = self.client.get(f"/api/sales/{self.sale.id}/").json()["sale"]
        self.assertFalse(detail["payments"][1]["pending"])

    def test_bank_reference_cannot_be_used_twice_on_the_same_account(self):
        self.grant("view_paymentreconciliation", "add_paymentreconciliation")
        _, another_payment = self.create_sale()
        self.assertEqual(self.confirm().status_code, 201)
        self.assertEqual(self.confirm(another_payment).status_code, 409)
        another_payment.refresh_from_db()
        self.assertTrue(another_payment.pending)
        self.assertEqual(self.confirm(another_payment, bank_account="Cuenta secundaria").status_code, 201)

    def test_closing_keeps_original_pending_status_after_conciliation(self):
        self.grant("add_sale", "view_paymentreconciliation", "add_paymentreconciliation", "view_sale")
        close = self.client.post("/api/shift/", {
            "shift_id": self.shift.id, "action": "close", "amount": "300.00",
        }, content_type="application/json")
        self.assertEqual(close.status_code, 200, close.json())
        before = close.json()["shift"]
        self.assertEqual(Decimal(before["payment_totals"][3]["pending"]), Decimal("68.00"))
        self.assertEqual(self.confirm().status_code, 201)
        after = self.client.get("/api/shift/").json()["last_closed"]
        self.assertEqual(before, after)
        self.grant("view_shift")
        archived = self.client.get(f"/api/shift-closings/{self.shift.id}/").json()["shift"]
        self.assertEqual(archived, {**before, "cashier_username": self.user.username})
        report = self.client.get("/api/reports/sales/").json()["totals"]
        self.assertEqual(Decimal(report["confirmed"]), Decimal("118.00"))
        self.assertEqual(Decimal(report["pending"]), Decimal("0.00"))

    def test_shift_closing_history_filters_and_requires_supervision_permission(self):
        other = User.objects.create_user("Otra-Caja")
        midnight = datetime(2025, 5, 10, 4, tzinfo=timezone.utc)
        closing = Shift.objects.create(cashier=other, opening_cash="100", counted_cash="100", closed_at=midnight)
        Shift.objects.create(cashier=other, opening_cash="100", counted_cash="100",
                             closed_at=midnight.replace(hour=3, minute=59))
        newest = Shift.objects.create(cashier=other, opening_cash="200", counted_cash="200", closed_at=midnight)
        path = "/api/shift-closings/"
        filters = {"cashier": "otra", "start": "2025-05-10", "end": "2025-05-10"}

        self.grant("add_sale", "view_sale")
        self.assertFalse(self.client.get("/api/session/").json()["user"]["view_shift_closings"])
        self.assertEqual(self.client.get(path, filters).status_code, 403)
        self.assertEqual(self.client.get(f"{path}{closing.id}/").status_code, 403)

        call_command("setup_roles", stdout=StringIO())
        self.user.groups.add(Group.objects.get(name="Supervisión"))
        self.assertTrue(self.client.get("/api/session/").json()["user"]["view_shift_closings"])
        response = self.client.get(path, filters)
        self.assertEqual(response.status_code, 200, response.json())
        self.assertEqual([row["id"] for row in response.json()["shifts"]], [newest.id, closing.id])
        self.assertEqual(self.client.get(path, {"cashier": "finanzas"}).json()["shifts"], [])
        self.assertEqual(self.client.get(f"{path}{self.shift.id}/").status_code, 404)
        self.assertEqual(self.client.get(path, {"page": "0"}).status_code, 400)

    def test_report_and_csv_use_sale_day_in_santo_domingo_and_count_mixed_sale_once(self):
        self.grant("view_sale")
        Sale.objects.filter(pk=self.sale.pk).update(created_at=datetime(2025, 5, 10, 4, tzinfo=timezone.utc))
        excluded, _ = self.create_sale()
        Sale.objects.filter(pk=excluded.pk).update(
            created_at=datetime(2025, 5, 10, 3, 59, tzinfo=timezone.utc),
        )
        filters = {"start": "2025-05-10", "end": "2025-05-10"}
        response = self.client.get("/api/reports/sales/", filters)
        self.assertEqual(response.status_code, 200, response.json())
        report = response.json()
        day = report["days"][0]
        self.assertEqual(day["date"], "2025-05-10")
        self.assertEqual(report["totals"]["count"], 1)
        self.assertEqual(Decimal(day["total"]), Decimal("118.00"))
        self.assertEqual(Decimal(day["confirmed"]), Decimal("50.00"))
        self.assertEqual(Decimal(day["pending"]), Decimal("68.00"))
        csv_response = self.client.get("/api/reports/sales/", {**filters, "format": "csv"})
        self.assertIn("attachment", csv_response["Content-Disposition"])
        rows = list(csv.reader(StringIO(csv_response.content.decode("utf-8-sig"))))
        self.assertEqual(rows[1], [
            "2025-05-10", "1", "100.00", "18.00", "118.00", "50.00", "68.00", "0.00", "0.00", "118.00", "0.00", "0.00",
        ])
        self.assertEqual(self.client.get("/api/reports/sales/", {"start": "1900-01-01"}).status_code, 400)

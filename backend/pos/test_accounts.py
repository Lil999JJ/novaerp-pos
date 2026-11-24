from datetime import UTC, datetime, timedelta
from io import StringIO

from django.contrib.auth.models import Group, User
from django.core.management import call_command
from django.test import Client, TestCase
from django.utils import timezone

from .models import AuditEvent, PasswordRecovery, Shift, UserSessionVersion


class AccountTests(TestCase):
    path = "/api/admin/users/"
    password = "Aventana!Ingreso7263"

    @classmethod
    def setUpTestData(cls):
        call_command("setup_roles", stdout=StringIO())
        cls.admin = User.objects.create_user("administracion", is_superuser=True, is_staff=True)
        cls.operator = User.objects.create_user("cajero-norte")
        cls.operator.groups.add(Group.objects.get(name="Caja"))

    def create(self, **changes):
        payload = {"username": "cajero-sur", "first_name": "Ana", "last_name": "Pérez",
                   "password": self.password, "roles": ["Caja", "Inventario"]}
        return self.client.post(self.path, payload | changes, content_type="application/json")

    def test_audit_role_sees_only_matching_events_and_never_recovery_credentials(self):
        self.client.force_login(self.operator)
        self.assertEqual(self.client.get("/api/audit/").status_code, 403)
        self.client.force_login(self.admin)
        role_url = f"{self.path}{self.operator.pk}/roles/"
        for _ in range(2):
            self.assertEqual(self.client.post(role_url, {"roles": ["Finanzas"]}, content_type="application/json").status_code, 200)
        event = AuditEvent.objects.get(action=AuditEvent.Action.ROLES_CHANGED)
        self.assertEqual(event.actor_user_id, self.admin.pk)
        self.assertEqual(event.subject_id, self.operator.pk)
        self.assertIn("Antes: Caja", event.detail)
        self.assertIn("Después: Finanzas", event.detail)
        AuditEvent.objects.filter(pk=event.pk).update(occurred_at=datetime(2026, 7, 2, 3, 59, tzinfo=UTC))
        issue = self.client.post(f"{self.path}{self.operator.pk}/recovery/", {}, content_type="application/json")
        token = issue.json()["fragment"].split("/")[-1]
        AuditEvent.objects.filter(action=AuditEvent.Action.RECOVERY_ISSUED).update(
            occurred_at=datetime(2026, 7, 2, 4, 0, tzinfo=UTC),
        )
        auditor = User.objects.create_user("auditor-prueba")
        auditor.groups.add(Group.objects.get(name="Auditoría"))
        self.client.force_login(auditor)
        self.assertTrue(self.client.get("/api/session/").json()["user"]["view_audit_log"])
        filters = {"start": "2026-07-02", "end": "2026-07-02", "actor": "ADMIN"}
        response = self.client.get("/api/audit/", filters)
        self.assertEqual(response.status_code, 200, response.json())
        self.assertNotContains(response, token)
        rows = response.json()["events"]
        self.assertEqual([row["action"] for row in rows], [AuditEvent.Action.RECOVERY_ISSUED])
        self.assertEqual(rows[0]["actor_username"], self.admin.username)
        self.assertEqual(self.client.get("/api/audit/", {**filters, "action": "roles_changed"}).json()["events"], [])
        self.assertEqual(self.client.post("/api/audit/", {}).status_code, 405)

    def test_creates_operational_account_with_validated_hashed_password_and_roles(self):
        self.client.force_login(self.admin)
        self.assertTrue(self.client.get("/api/session/").json()["user"]["manage_users"])
        self.assertEqual(self.create(password="12345678").status_code, 400)
        self.assertEqual(self.create(is_superuser=True).status_code, 400)
        self.assertEqual(self.create(roles=["Administración"]).status_code, 400)
        self.assertEqual(self.create(roles=["Caja", "Caja"]).status_code, 400)

        response = self.create()
        self.assertEqual(response.status_code, 201, response.json())
        account = User.objects.get(username="cajero-sur")
        self.assertTrue(account.check_password(self.password))
        self.assertNotEqual(account.password, self.password)
        self.assertNotIn("password", response.json()["user"])
        self.assertFalse(account.is_staff)
        self.assertFalse(account.is_superuser)
        self.assertEqual(self.create().status_code, 409)
        rows = self.client.get(self.path, {"q": "ana"}).json()["users"]
        self.assertEqual([row["id"] for row in rows], [account.pk])
        runtime = Client()
        logged_in = runtime.post("/api/login/", {"username": account.username, "password": self.password},
                                 content_type="application/json").json()["user"]
        self.assertTrue(logged_in["sell"])
        self.assertTrue(logged_in["manage_inventory"])
        self.assertFalse(logged_in["manage_users"])

    def test_changes_roles_for_regular_users_and_requires_superuser_and_csrf(self):
        target = f"{self.path}{self.operator.pk}/roles/"
        self.assertEqual(self.client.get(self.path).status_code, 401)
        self.client.force_login(self.operator)
        self.assertEqual(self.client.get(self.path).status_code, 403)
        self.assertEqual(self.create().status_code, 403)
        self.assertEqual(self.client.post(target, {"roles": ["Supervisión"]}, content_type="application/json").status_code, 403)

        guarded = Client(enforce_csrf_checks=True)
        guarded.force_login(self.admin)
        self.assertEqual(guarded.post(target, {"roles": ["Finanzas"]}, content_type="application/json").status_code, 403)
        custom = Group.objects.create(name="Grupo interno")
        self.operator.groups.add(custom)
        self.operator.set_password(self.password)
        self.operator.save(update_fields=["password"])
        runtime = Client()
        runtime.force_login(self.operator)
        self.assertEqual(runtime.get("/api/shift/").status_code, 200)
        self.client.force_login(self.admin)
        self.assertEqual(self.client.post(f"{self.path}{self.admin.pk}/roles/", {"roles": ["Caja"]},
                                          content_type="application/json").status_code, 404)
        response = self.client.post(target, {"roles": ["Finanzas"]}, content_type="application/json")
        self.assertEqual(response.status_code, 200, response.json())
        self.assertEqual(response.json()["user"]["roles"], ["Finanzas"])
        self.assertTrue(self.operator.groups.filter(pk=custom.pk).exists())
        self.assertEqual(runtime.get("/api/shift/").status_code, 401)
        credentials = {"username": self.operator.username, "password": self.password}
        self.assertEqual(runtime.post("/api/login/", credentials, content_type="application/json").status_code, 200)
        self.assertEqual(runtime.get("/api/shift/").status_code, 403)
        self.assertEqual(runtime.get("/api/reconciliation/").status_code, 200)

    def test_revokes_all_devices_and_keeps_account_active(self):
        self.operator.set_password(self.password)
        self.operator.save(update_fields=["password"])
        first, second = Client(), Client()
        credentials = {"username": self.operator.username, "password": self.password}
        self.assertEqual(first.post("/api/login/", credentials, content_type="application/json").status_code, 200)
        second.force_login(self.operator)
        self.assertEqual(second.get("/api/shift/").status_code, 200)

        path = f"{self.path}{self.operator.pk}/access/"
        self.assertEqual(second.post(path, {"action": "revoke"}, content_type="application/json").status_code, 403)
        self.client.force_login(self.admin)
        guarded = Client(enforce_csrf_checks=True)
        guarded.force_login(self.admin)
        self.assertEqual(guarded.post(path, {"action": "revoke"}, content_type="application/json").status_code, 403)
        self.assertEqual(self.client.post(path, {"action": "revoke"}, content_type="application/json").json(), {"active": True})
        self.assertEqual(first.get("/api/shift/").status_code, 401)
        self.assertIsNone(second.get("/api/session/").json()["user"])
        self.assertEqual(second.post("/api/login/", credentials, content_type="application/json").status_code, 200)
        self.assertEqual(second.get("/api/shift/").status_code, 200)

    def test_reactivation_requires_fresh_login_and_preserves_open_shift(self):
        self.operator.set_password(self.password)
        self.operator.save(update_fields=["password"])
        shift = Shift.objects.create(cashier=self.operator, opening_cash="500.00")
        runtime = Client()
        runtime.force_login(self.operator)
        self.assertEqual(runtime.get("/api/shift/").json()["shift"]["id"], shift.pk)
        self.client.force_login(self.admin)
        path = f"{self.path}{self.operator.pk}/access/"

        def change(action):
            return self.client.post(path, {"action": action}, content_type="application/json")

        self.assertEqual(change("delete").status_code, 400)
        self.assertEqual(self.client.post(f"{self.path}{self.admin.pk}/access/", {"action": "deactivate"},
                                          content_type="application/json").status_code, 404)
        self.assertEqual(change("deactivate").json(), {"active": False})
        revision = UserSessionVersion.objects.get(user=self.operator).version
        self.assertEqual(change("deactivate").json(), {"active": False})
        self.assertEqual(UserSessionVersion.objects.get(user=self.operator).version, revision)
        credentials = {"username": self.operator.username, "password": self.password}
        self.assertEqual(Client().post("/api/login/", credentials, content_type="application/json").status_code, 401)
        self.assertEqual(change("activate").json(), {"active": True})
        self.assertEqual(runtime.get("/api/shift/").status_code, 401)
        self.assertEqual(runtime.post("/api/login/", credentials, content_type="application/json").status_code, 200)
        self.assertEqual(runtime.get("/api/shift/").json()["shift"]["id"], shift.pk)

    def test_password_recovery_replaces_links_and_ends_existing_sessions(self):
        issue_path = f"{self.path}{self.operator.pk}/recovery/"
        redeem_path = f"/api/password/recovery/{self.operator.pk}/"
        self.operator.set_password(self.password)
        self.operator.save(update_fields=["password"])
        previous = Client()
        previous.force_login(self.operator)
        self.client.force_login(self.operator)
        self.assertEqual(self.client.post(issue_path, {}, content_type="application/json").status_code, 403)
        self.client.force_login(self.admin)

        def issue():
            response = self.client.post(issue_path, {}, content_type="application/json")
            self.assertEqual(response.status_code, 201)
            self.assertEqual(response["Cache-Control"], "no-store")
            return response.json()["fragment"].split("/")[-1]

        recipient = Client(enforce_csrf_checks=True)
        old_token = issue()
        new_token = issue()
        self.assertNotEqual(old_token, new_token)
        self.assertNotEqual(PasswordRecovery.objects.get(user=self.operator).token_digest, new_token)
        new_password = "Palmira.Nueva4169"

        def redeem(token, password=new_password, csrf=""):
            return recipient.post(redeem_path, {"token": token, "password": password},
                                  content_type="application/json", HTTP_X_CSRFTOKEN=csrf)

        self.assertEqual(redeem(new_token).status_code, 403)
        csrf = recipient.get("/api/session/").json()["csrf"]
        self.assertEqual(redeem(old_token, csrf=csrf).status_code, 400)
        self.assertEqual(redeem(new_token, "12345678", csrf).status_code, 400)
        self.assertEqual(redeem(new_token, csrf=csrf).status_code, 200)
        self.assertEqual(redeem(new_token, csrf=csrf).status_code, 400)
        self.assertFalse(PasswordRecovery.objects.filter(user=self.operator).exists())
        self.assertEqual(previous.get("/api/shift/").status_code, 401)
        self.operator.refresh_from_db()
        self.assertTrue(self.operator.check_password(new_password))
        self.assertFalse(self.operator.check_password(self.password))

    def test_password_recovery_checks_expiry_and_account_status(self):
        self.client.force_login(self.admin)
        path = f"{self.path}{self.operator.pk}/recovery/"
        token = self.client.post(path, {}, content_type="application/json").json()["fragment"].split("/")[-1]
        reset = f"/api/password/recovery/{self.operator.pk}/"
        payload = {"token": token, "password": self.password}
        PasswordRecovery.objects.filter(user=self.operator).update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.client.post(reset, payload, content_type="application/json").status_code, 400)
        token = self.client.post(path, {}, content_type="application/json").json()["fragment"].split("/")[-1]
        action = f"{self.path}{self.operator.pk}/access/"
        self.assertEqual(self.client.post(action, {"action": "deactivate"}, content_type="application/json").status_code, 200)
        self.assertEqual(self.client.post(path, {}, content_type="application/json").status_code, 404)
        self.assertEqual(self.client.post(action, {"action": "activate"}, content_type="application/json").status_code, 200)
        self.assertEqual(self.client.post(reset, {**payload, "token": token}, content_type="application/json").status_code, 400)

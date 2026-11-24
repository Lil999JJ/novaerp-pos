from io import StringIO
from unittest.mock import patch

import pyotp
from cryptography.fernet import Fernet
from django.contrib.auth.models import Group, User
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from .models import AdministratorMFA
from .roles import ROLE_PERMISSIONS


@override_settings(NOVAERP_MFA_KEY=Fernet.generate_key().decode("ascii"))
class AdministratorMFATests(TestCase):
    password = "Autenticador!Ingreso9608"

    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_superuser("admin-prueba", password=cls.password)

    def post(self, client, path, **data):
        return client.post(path, data, content_type="application/json")

    def enroll(self, timestamp):
        self.client.force_login(self.admin)
        self.assertEqual(self.post(self.client, "/api/mfa/setup/", password="erronea").status_code, 400)
        response = self.post(self.client, "/api/mfa/setup/", password=self.password)
        self.assertEqual(response.status_code, 200, response.json())
        secret = response.json()["secret"]
        result = self.post(self.client, "/api/mfa/enable/", code=pyotp.TOTP(secret).at(timestamp))
        self.assertEqual(result.status_code, 201, result.json())
        self.assertEqual(result["Cache-Control"], "no-store")
        return secret, result.json()["backup_codes"]

    def begin(self, client):
        result = self.post(client, "/api/login/", username=self.admin.username, password=self.password)
        self.assertEqual(result.status_code, 200)
        self.assertIsNone(result.json()["user"])
        self.assertTrue(result.json()["mfa_required"])

    @override_settings(NOVAERP_REQUIRE_ADMIN_MFA=True)
    def test_administrator_must_enroll_before_using_production_api(self):
        response = self.post(self.client, "/api/login/", username=self.admin.username, password=self.password)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["user"]["mfa_setup_required"])
        self.assertEqual(self.client.get("/api/dashboard/").status_code, 403)

        timestamp = int(timezone.now().timestamp())
        with patch("pos.mfa.now_seconds", return_value=timestamp):
            self.enroll(timestamp)

        self.assertFalse(self.client.get("/api/session/").json()["user"]["mfa_setup_required"])
        self.assertEqual(self.client.get("/api/dashboard/").status_code, 200)

    def test_enrollment_revokes_other_sessions_and_login_rejects_replayed_codes(self):
        existing = Client()
        existing.force_login(self.admin)
        timestamp = int(timezone.now().timestamp())
        with patch("pos.mfa.now_seconds", return_value=timestamp):
            secret, backups = self.enroll(timestamp)
            device = AdministratorMFA.objects.get(user=self.admin)
            self.assertNotIn(secret.encode("ascii"), bytes(device.encrypted_secret))
            self.assertNotIn(backups[0], device.backup_digests)
            self.assertIsNone(existing.get("/api/session/").json()["user"])
            self.assertTrue(self.client.get("/api/session/").json()["user"]["mfa_enabled"])
            self.assertEqual(self.post(self.client, "/api/mfa/setup/", password=self.password).status_code, 409)

        with patch("pos.mfa.now_seconds", return_value=timestamp + 60):
            first, second, third = Client(), Client(), Client()
            self.begin(first)
            self.assertTrue(first.get("/api/session/").json()["mfa_required"])
            self.assertEqual(first.get("/api/admin/users/").status_code, 401)
            code = pyotp.TOTP(secret).at(timestamp + 60)
            success = self.post(first, "/api/mfa/verify/", code=code)
            self.assertEqual(success.status_code, 200, success.json())
            self.assertEqual(first.get("/api/admin/users/").status_code, 200)
            self.begin(second)
            self.assertEqual(self.post(second, "/api/mfa/verify/", code=code).status_code, 400)
            self.assertEqual(self.post(second, "/api/mfa/verify/", code=backups[0]).status_code, 200)
            self.begin(third)
            self.assertEqual(self.post(third, "/api/mfa/verify/", code=backups[0]).status_code, 400)

    def test_enforces_throttling_across_challenges_and_expiry_per_browser(self):
        timestamp = int(timezone.now().timestamp())
        with patch("pos.mfa.now_seconds", return_value=timestamp):
            _, backups = self.enroll(timestamp)
            first, second = Client(), Client()
            self.begin(first)
            for _ in range(5):
                self.assertEqual(self.post(first, "/api/mfa/verify/", code="invalido").status_code, 400)
            self.begin(second)
            self.assertEqual(self.post(second, "/api/mfa/verify/", code=backups[0]).status_code, 429)
        with patch("pos.mfa.now_seconds", return_value=timestamp + 301):
            self.assertEqual(self.post(second, "/api/mfa/verify/", code=backups[0]).status_code, 410)

    def test_console_reset_requires_confirmation_and_revokes_sessions(self):
        self.enroll(int(timezone.now().timestamp()))
        with self.assertRaises(CommandError):
            call_command("reset_admin_mfa", self.admin.username, stdout=StringIO())
        self.assertTrue(AdministratorMFA.objects.filter(user=self.admin).exists())
        call_command("reset_admin_mfa", self.admin.username, confirm=True, stdout=StringIO())
        self.assertFalse(AdministratorMFA.objects.filter(user=self.admin).exists())
        self.assertIsNone(self.client.get("/api/session/").json()["user"])
        response = self.post(self.client, "/api/login/", username=self.admin.username, password=self.password)
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["user"]["mfa_enabled"])

    @override_settings(NOVAERP_REQUIRE_MFA_ROLES={"Finanzas"})
    def test_role_policy_accepts_multiple_roles_and_enrollment_keeps_permissions(self):
        call_command("setup_roles", stdout=StringIO())
        operator = User.objects.create_user("operador-mfa", password=self.password)
        cashier, finance = (Group.objects.get(name=name) for name in ("Caja", "Finanzas"))
        operator.groups.add(cashier)
        self.client.force_login(operator)
        self.assertFalse(self.client.get("/api/session/").json()["user"]["mfa_setup_required"])
        operator.groups.add(finance)
        self.assertTrue(self.client.get("/api/session/").json()["user"]["mfa_setup_required"])
        self.assertEqual(self.client.get("/api/shift/").status_code, 403)

        timestamp = int(timezone.now().timestamp())
        with patch("pos.mfa.now_seconds", return_value=timestamp):
            response = self.post(self.client, "/api/mfa/setup/", password=self.password)
            self.assertEqual(response.status_code, 200, response.json())
            totp = pyotp.TOTP(response.json()["secret"])
            self.assertEqual(self.post(self.client, "/api/mfa/enable/", code=totp.at(timestamp)).status_code, 201)
        user = self.client.get("/api/session/").json()["user"]
        self.assertTrue(user["mfa_enabled"])
        self.assertFalse(user["mfa_setup_required"])
        self.assertEqual(self.client.get("/api/shift/").status_code, 200)
        self.assertEqual(self.client.get("/api/admin/users/").status_code, 403)

        fresh = Client()
        result = self.post(fresh, "/api/login/", username=operator.username, password=self.password)
        self.assertTrue(result.json()["mfa_required"])
        self.assertEqual(fresh.get("/api/shift/").status_code, 401)
        with patch("pos.mfa.now_seconds", return_value=timestamp + 30):
            self.assertEqual(self.post(fresh, "/api/mfa/verify/", code=totp.at(timestamp + 30)).status_code, 200)
        self.assertEqual(fresh.get("/api/shift/").status_code, 200)

    @override_settings(NOVAERP_REQUIRE_MFA_ROLES={"*"})
    def test_all_accounts_can_enroll_when_mfa_is_required(self):
        for role in ROLE_PERMISSIONS:
            with self.subTest(role=role):
                group = Group.objects.create(name=role)
                user = User.objects.create_user(f"operador-{group.pk}", password=self.password)
                user.groups.add(group)
                client = Client()
                client.force_login(user)
                self.assertTrue(client.get("/api/session/").json()["user"]["mfa_setup_required"])
                self.assertEqual(client.get("/api/dashboard/").status_code, 403)
                self.assertEqual(self.post(client, "/api/mfa/setup/", password=self.password).status_code, 200)

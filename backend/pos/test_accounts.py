from io import StringIO

from django.contrib.auth.models import Group, User
from django.core.management import call_command
from django.test import Client, TestCase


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
        self.assertEqual(runtime.get("/api/shift/").status_code, 403)
        self.assertEqual(runtime.get("/api/reconciliation/").status_code, 200)

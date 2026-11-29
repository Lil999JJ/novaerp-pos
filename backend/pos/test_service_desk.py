from django.contrib.auth.models import User
from django.test import Client, TestCase

from .models import ServiceClient, ServiceEmployee, ServiceRequest


class ServicePortalTests(TestCase):
    prefix = "/api/services-portal/"
    password = "Clav3-de-Prueba-77!"

    def post(self, client, path, data):
        return client.post(self.prefix + path, data, content_type="application/json")

    def test_registration_assignment_history_and_report(self):
        admin = User.objects.create_superuser("admin", "admin@example.org", self.password)
        administrator = Client()
        administrator.force_login(admin)
        visitor = Client()
        self.assertEqual(self.post(visitor, "register/", {
            "name": "Ana Ruiz", "email": "ana@example.org", "password": self.password,
            "document": "12345678901", "phone": "8095550101",
        }).status_code, 201)
        session = visitor.post("/api/login/", {"username": "ana@example.org", "password": self.password},
                               content_type="application/json")
        self.assertEqual(session.status_code, 200)
        self.assertEqual(self.post(administrator, "directory/services/", {
            "name": "Diagnóstico", "price": "1350.00",
        }).status_code, 200)
        self.assertEqual(self.post(administrator, "directory/employees/", {
            "name": "Luis Peña", "email": "luis@example.org", "password": self.password,
            "specialty": "Soporte", "available": True,
        }).status_code, 200)
        workspace = administrator.get(self.prefix + "workspace/").json()
        self.assertEqual(workspace["report"]["clients"], 1)
        service = workspace["services"][0]["id"]
        employee = ServiceEmployee.objects.get()
        self.assertEqual(self.post(visitor, "directory/services/", {"name": "Otro", "price": 1}).status_code, 403)
        result = self.post(visitor, "requests/", {
            "service_id": service, "priority": "high", "description": "Revisar equipo.",
        })
        self.assertEqual(result.status_code, 201)
        item = result.json()["id"]
        staff = Client()
        staff.force_login(employee.user)
        self.assertEqual(staff.get(f"{self.prefix}requests/{item}/").status_code, 404)
        self.assertEqual(self.post(administrator, f"requests/{item}/", {
            "employee_id": employee.pk, "status": "working",
        }).status_code, 200)
        self.assertEqual(self.post(staff, f"requests/{item}/", {"status": "done"}).status_code, 200)
        self.assertEqual(ServiceRequest.objects.get(pk=item).employee_id, employee.pk)
        history = visitor.get(f"{self.prefix}requests/{item}/").json()["history"]
        self.assertEqual([entry["current"] for entry in history], ["pending", "working", "done"])
        report = administrator.get(self.prefix + "workspace/").json()["report"]
        self.assertEqual(report["statuses"], {"done": 1})
        self.assertEqual(report["services"][0]["total"], 1)
        self.assertEqual(report["employees"][0]["completed"], 1)
        client = ServiceClient.objects.get()
        self.assertEqual(self.post(administrator, "directory/clients/", {
            "id": client.pk, "name": "Ana Ruiz", "email": "ana@example.org", "active": False,
        }).status_code, 200)
        self.assertEqual(visitor.get(self.prefix + "workspace/").status_code, 403)


    def test_administrators_can_change_roles_and_revoke_previous_sessions(self):
        owner = User.objects.create_superuser("owner", "owner@example.org", self.password)
        administrator = Client()
        administrator.force_login(owner)
        visitor = Client()
        signup = self.post(visitor, "register/", {
            "name": "Alex Ruiz", "email": "alex@example.org", "password": self.password,
        })
        self.assertEqual(signup.status_code, 201)
        account = User.objects.get(username="alex@example.org")
        visitor.force_login(account)
        endpoint = f"accounts/{account.pk}/role/"

        self.assertEqual(visitor.get(self.prefix + "accounts/").status_code, 403)
        self.assertEqual(self.post(visitor, endpoint, {"role": "admin"}).status_code, 403)
        self.assertEqual(self.post(administrator, endpoint, {"role": "employee"}).status_code, 409)
        self.assertEqual(self.post(administrator, f"accounts/{owner.pk}/role/", {"role": "client"}).status_code, 403)

        self.assertEqual(self.post(administrator, endpoint, {"role": "admin"}).status_code, 200)
        self.assertEqual(visitor.get(self.prefix + "workspace/").status_code, 401)
        listed = {row["id"]: row for row in administrator.get(self.prefix + "accounts/").json()["accounts"]}
        self.assertEqual(listed[account.pk]["role"], "admin")
        self.assertFalse(listed[owner.pk]["editable"])
        self.assertEqual(self.post(administrator, endpoint, {"role": "client"}).status_code, 200)
        account.refresh_from_db()
        self.assertFalse(account.is_superuser)
        self.assertFalse(account.is_staff)
        self.assertTrue(ServiceClient.objects.filter(user=account).exists())

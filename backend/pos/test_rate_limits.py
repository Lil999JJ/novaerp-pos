from datetime import timedelta
from unittest.mock import patch

from django.test import RequestFactory, TestCase, override_settings
from django.utils import timezone

from .models import RateWindow
from .rate_limits import allow, client_address


class RateLimitTests(TestCase):
    def test_attempts_persist_and_expiration_opens_a_new_window(self):
        self.assertTrue(allow("login-account", "test-user", 2, 300))
        self.assertTrue(allow("login-account", "test-user", 2, 300))
        self.assertFalse(allow("login-account", "test-user", 2, 300))
        self.assertEqual(RateWindow.objects.get().attempts, 2)

        with patch("pos.rate_limits.timezone.now", return_value=timezone.now() + timedelta(seconds=301)):
            self.assertTrue(allow("login-account", "test-user", 2, 300))
            self.assertEqual(RateWindow.objects.get().attempts, 1)

    @override_settings(NOVAERP_EDGE_SECRET="test-relay")
    def test_client_address_uses_edge_header_only_for_the_configured_proxy(self):
        request = RequestFactory().get("/", headers={"X-NovaERP-Client-IP": "2001:db8::1"})
        self.assertEqual(client_address(request), "127.0.0.1")
        request = RequestFactory().get("/", headers={
            "X-NovaERP-Client-IP": "2001:db8::1",
            "X-NovaERP-Proxy": "test-relay",
        })
        self.assertEqual(client_address(request), "2001:db8::1")

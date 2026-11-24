import os
import re
from pathlib import Path

import dj_database_url

from pos.roles import ROLE_PERMISSIONS

BASE_DIR = Path(__file__).resolve().parent
DEBUG = os.getenv("DJANGO_DEBUG") == "1"
NOVAERP_MFA_KEY = os.getenv("NOVAERP_MFA_KEY", "")
NOVAERP_REQUIRE_ADMIN_MFA = not DEBUG
NOVAERP_REQUIRE_MFA_ROLES = frozenset(
    role.strip() for role in os.getenv("NOVAERP_REQUIRE_MFA_ROLES", "").split(",") if role.strip()
)
if NOVAERP_REQUIRE_MFA_ROLES != {"*"} and NOVAERP_REQUIRE_MFA_ROLES.difference(ROLE_PERMISSIONS):
    raise RuntimeError("NOVAERP_REQUIRE_MFA_ROLES debe contener roles de NovaERP o solo *.")
NOVAERP_EDGE_SECRET = os.getenv("NOVAERP_EDGE_SECRET", "")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
NOVAERP_GEMINI_MODEL = os.getenv("NOVAERP_GEMINI_MODEL", "gemini-3.5-flash-lite").strip()
SECRET_KEY = os.getenv("DJANGO_SECRET_KEY") or (
    "django-insecure-local-development-only" if DEBUG else ""
)
if not SECRET_KEY:
    raise RuntimeError("Configura DJANGO_SECRET_KEY.")

ALLOWED_HOSTS = os.getenv("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1").split(",")
CSRF_TRUSTED_ORIGINS = os.getenv(
    "DJANGO_TRUSTED_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173" if DEBUG else "",
).split(",") if DEBUG or os.getenv("DJANGO_TRUSTED_ORIGINS") else []

DATABASE_URL = os.getenv("DATABASE_URL")
NOVAERP_DB_SCHEMA = os.getenv("NOVAERP_DB_SCHEMA", "")
if NOVAERP_DB_SCHEMA and not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", NOVAERP_DB_SCHEMA):
    raise RuntimeError("NOVAERP_DB_SCHEMA debe ser un identificador PostgreSQL válido.")
if DATABASE_URL:
    database = dj_database_url.parse(DATABASE_URL)
    if not DEBUG and database["ENGINE"] == "django.db.backends.postgresql":
        sslmode = database.setdefault("OPTIONS", {}).setdefault("sslmode", "require")
        if sslmode not in {"require", "verify-ca", "verify-full"}:
            raise RuntimeError("PostgreSQL requiere TLS en producción.")
    DATABASES = {"default": database}
elif DEBUG:
    DATABASES = {"default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": BASE_DIR / "db.sqlite3",
        "OPTIONS": {"transaction_mode": "IMMEDIATE"},
    }}
else:
    raise RuntimeError("Configura DATABASE_URL.")

INSTALLED_APPS = [
    "django.contrib.auth", "django.contrib.contenttypes", "django.contrib.sessions",
    "django.contrib.staticfiles", "pos.apps.PosConfig",
]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "pos.session_access.enforce_session_version",
]
ROOT_URLCONF = "urls"
WSGI_APPLICATION = "wsgi.application"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
LANGUAGE_CODE = "es-do"
TIME_ZONE = "America/Santo_Domingo"
USE_TZ = True
STATIC_URL = "/static/"
CSRF_COOKIE_SECURE = SESSION_COOKIE_SECURE = not DEBUG
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_AGE = 60 * 60 * 8
SESSION_EXPIRE_AT_BROWSER_CLOSE = True
SECURE_SSL_REDIRECT = not DEBUG
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_HSTS_SECONDS = 31536000 if not DEBUG else 0
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"
CSRF_FAILURE_VIEW = "pos.views.csrf_rejected"
X_FRAME_OPTIONS = "DENY"
DATA_UPLOAD_MAX_MEMORY_SIZE = 65536
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": f"django.contrib.auth.password_validation.{validator}"}
    for validator in (
        "UserAttributeSimilarityValidator", "MinimumLengthValidator",
        "CommonPasswordValidator", "NumericPasswordValidator",
    )
]

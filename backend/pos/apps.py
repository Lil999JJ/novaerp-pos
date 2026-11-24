from django.apps import AppConfig
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.db.backends.signals import connection_created


def set_database_schema(sender, connection, **kwargs):
    schema = settings.NOVAERP_DB_SCHEMA
    if not schema or connection.vendor != "postgresql":
        return

    from psycopg import sql

    with connection.connection.cursor() as cursor:
        cursor.execute(sql.SQL("SET search_path TO {}").format(sql.Identifier(schema)))
        cursor.execute("SELECT current_schema()")
        active_schema = cursor.fetchone()[0]
    if active_schema != schema:
        connection.close()
        raise ImproperlyConfigured("El esquema PostgreSQL de NovaERP no existe o no es accesible.")


class PosConfig(AppConfig):
    name = "pos"

    def ready(self):
        connection_created.connect(set_database_schema, dispatch_uid="novaerp_database_schema")

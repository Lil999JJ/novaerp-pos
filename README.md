# NovaERP

ERP/POS web para República Dominicana. Esta primera entrega cubre acceso, catálogo,
turnos de caja, pagos, historial de ventas y tickets internos.

## Ejecutar en Windows

Desde la raíz del repositorio, crea el entorno con el intérprete local que uses
para Django. Django 5.2 admite Python 3.10 a 3.14 oficialmente. Para nuevos
entornos y despliegue se recomienda Python 3.14.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
$env:DJANGO_DEBUG = '1'
.\.venv\Scripts\python.exe backend/manage.py migrate
.\.venv\Scripts\python.exe backend/manage.py setup_roles
.\.venv\Scripts\python.exe backend/manage.py createsuperuser
.\.venv\Scripts\python.exe backend/manage.py runserver 127.0.0.1:8000
```

Si `python` abre Microsoft Store, usa la ruta completa de un intérprete instalado
en el primer comando. Invocar el ejecutable de `.venv` evita cambiar la política de
ejecución de PowerShell. En desarrollo, se usa SQLite salvo que se configure
`DATABASE_URL`.

En otra terminal:

```powershell
Set-Location frontend
pnpm install --frozen-lockfile
pnpm dev
```

Abre http://localhost:5173. Vite reenvía `/api` a Django. Para probar la caja,
registra un producto en Inventario, abre un turno y registra una venta.
Si el puerto 8000 está ocupado, inicia Django en otro puerto y configura
`$env:NOVAERP_API_TARGET = 'http://127.0.0.1:8015'` antes de ejecutar `pnpm dev`.

## Pruebas

```powershell
$env:DJANGO_DEBUG = '1'
.\.venv\Scripts\python.exe backend/manage.py test pos
pnpm --dir frontend lint
pnpm --dir frontend build
```

## Despliegue

La arquitectura prevista usa Cloudflare Pages para React, Render para Django
y PostgreSQL en Supabase. La API necesita `DJANGO_SECRET_KEY`,
`DJANGO_ALLOWED_HOSTS`, `DJANGO_TRUSTED_ORIGINS` y `DATABASE_URL` en el servidor.
El frontend espera una ruta `/api` del mismo origen. En Pages, configura el
proxy HTTPS de esa ruta hacia Render antes de desplegar. Conserva las
credenciales en el entorno del backend.

La primera entrega tiene un catálogo compartido y turnos por cajero. Los
pagos no electrónicos quedan como registros operativos. Depósitos y
transferencias se guardan como pendientes. La conciliación, el manejo de
sucursales, MFA, compras, cotizaciones, cámara e IA forman parte de entregas posteriores.

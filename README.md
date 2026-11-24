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

## Cierres de caja

Con un turno abierto, **Caja → Movimiento de efectivo** registra entradas o salidas
con importe y motivo. El movimiento actualiza el efectivo esperado y queda en el
detalle del cierre. Una salida que supere el efectivo esperado se rechaza.

En **Cierres de caja**, Supervisión puede filtrar los cierres por usuario del cajero
y fecha de cierre en Santo Domingo, consultar el arqueo e imprimirlo. En una base
existente, ejecuta `setup_roles` para habilitar el permiso del grupo Supervisión.

## Edición de productos

Inventario y Supervisión pueden editar los datos comerciales del producto y
marcarlo como inactivo o reactivarlo. El filtro **Estado** permite encontrar los
inactivos en Inventario. Los comprobantes históricos conservan sus datos y las
existencias se ajustan desde **Movimientos**. Para actualizar los permisos en una
base existente, ejecuta `setup_roles`.

En **Reporte de inventario**, los usuarios con acceso a movimientos de inventario
pueden consultar agotados, inactivos y existencias bajas según un límite ajustable.
La impresión y el CSV incluyen todos los productos que coinciden con los filtros.

En **Inventario → Importar CSV** puedes descargar la plantilla, revisar las filas
y confirmar el lote. El archivo debe estar en UTF-8 y admite hasta 200 productos
y 48 KB. Las columnas requeridas son `sku`, `nombre` y `precio`. `codigo_barras`,
`itbis` y `stock` son opcionales. El lote crea productos nuevos y registra sus
entradas iniciales de inventario.

## Usuarios y roles

Una cuenta administradora creada con `createsuperuser` puede abrir
**Administración → Usuarios** para crear cuentas operativas y actualizar sus
roles. Los perfiles disponibles se inicializan con `setup_roles`. Las cuentas
administradoras y las cuentas marcadas como personal de Django se gestionan
fuera de esta pantalla.

**Cerrar sesiones** obliga al usuario a iniciar sesión de nuevo en cada equipo.
Cambiar los roles de una cuenta también cierra sus sesiones activas.
**Desactivar** bloquea el acceso y también revoca las sesiones existentes. Al
reactivar una cuenta, el usuario debe volver a entrar. Si había un turno abierto,
el turno y sus movimientos quedan guardados.

Para recuperar una contraseña, Administración verifica la identidad y usa
**Recuperar contraseña** en la cuenta activa. El enlace dura 30 minutos y se
entrega directamente a la persona. Generar otro enlace invalida el anterior.
Al guardarse la nueva contraseña, se cierran las sesiones previas de esa cuenta.

Cada cuenta puede activar MFA en **Cuenta → Mi seguridad**
con una app autenticadora. Durante la activación se muestran seis códigos de
respaldo de un solo uso. Guarda esos códigos antes de cerrar la pantalla. La
activación revoca las otras sesiones de esa cuenta. En el siguiente inicio de
sesión se pedirá un código del autenticador o uno de respaldo.

En producción, define `NOVAERP_MFA_KEY` en el entorno de Django con una clave
Fernet. El entorno local de desarrollo admite una clave derivada de su secreto
de Django. Conserva la clave asociada a los datos al restaurar una copia.

Administración requiere MFA en producción. Para exigirlo también a roles
operativos, define `NOVAERP_REQUIRE_MFA_ROLES` en Django con los nombres exactos
separados por comas, por ejemplo `Finanzas,Supervisión,Auditoría`. Los roles
disponibles son Caja, Inventario, Compras, Finanzas, Supervisión y Auditoría.
Usa `*` para exigir MFA a todas las cuentas. Si una cuenta tiene varios roles,
basta con que uno lo requiera. Deja la variable vacía para que los roles
operativos puedan activarlo voluntariamente. Las cuentas obligadas que aún no
lo han configurado deben hacerlo antes de acceder a los módulos.

Si se pierde el autenticador, un operador de confianza del servidor puede
ejecutar `manage.py reset_admin_mfa USUARIO --confirm` después de verificar la
identidad. El comando revoca las sesiones y permite volver a activar MFA con
otro autenticador.

En **Administración → Bitácora**, Administración y el rol Auditoría pueden
consultar cambios de cuentas, recuperaciones, MFA, devoluciones, anulaciones
y ajustes aprobados de existencias. Los filtros usan la hora de Santo Domingo.
El registro comienza después de aplicar la migración. Ejecuta `setup_roles`
para actualizar el permiso del grupo Auditoría en una base existente.

## Borradores de compra con IA

En **Compras → Borrador con IA** puedes pegar una imagen de la factura o seleccionar
un PDF, JPG o PNG de hasta 5 MB. **Preparar borrador** lee el documento y permite
trasladar los datos a una nueva orden. Revisa proveedor, productos, cantidades y
costos antes de guardar.

Una coincidencia única por SKU o código de barras con un producto activo
se selecciona en la orden. Si el código coincide con varios productos o con
uno inactivo, la línea queda pendiente de revisión. Con permiso de alta en
Inventario, se puede registrar un producto nuevo desde la orden. Se confirma
el precio de venta y el ITBIS en su propio formulario. El costo de compra
queda en la orden, y las unidades solo entran al inventario al recibirlas.

La orden admite un número de factura opcional, que se precarga desde el borrador
o se vincula después con **Asociar factura**. Un mismo proveedor puede registrar
cada número una sola vez. El número queda visible en el listado y el detalle.

Puedes configurar `GEMINI_API_KEY` en el entorno de Django al desplegar o al
probar localmente. El modelo predeterminado es `gemini-3.5-flash-lite`.
`NOVAERP_GEMINI_MODEL` permite elegir otro modelo compatible. Para pruebas del plan gratuito, usa
documentos ficticios o anonimizados y consulta las condiciones de tratamiento de
datos de Google antes de usar documentos reales.

En **Clientes** y **Proveedores**, copia y pega los datos del contacto y pulsa
**Preparar ficha** para revisar el borrador editable. La coincidencia por RNC o
cédula consulta la ficha existente en el directorio. Para registrar una nueva ficha
se requiere el permiso de alta y una confirmación mediante **Guardar**.
Desde una factura de compra también se puede revisar y registrar un
proveedor nuevo sin salir de la orden.

## Cuentas por pagar

En **Finanzas → Cuentas por pagar**, Finanzas y Supervisión pueden registrar el
importe y vencimiento de una orden con factura asociada. Los abonos se anotan
con su fecha, método y referencia para calcular el saldo de la factura. Auditoría
puede consultar las cuentas y sus abonos. Ejecuta `setup_roles` después de migrar
para habilitar los nuevos permisos en una base existente.

Desde una orden en **Compras**, Supervisión puede devolver unidades recibidas
que todavía estén disponibles en inventario. La devolución queda en el
historial de la orden y genera una salida de inventario. Cuando el proveedor
envía la nota de crédito, Finanzas o Supervisión puede registrarla en la cuenta
por pagar de la misma orden. Se admite una nota por devolución, hasta el saldo
pendiente de la factura.

## Cuentas por cobrar

En **Caja**, Supervisión puede registrar una venta a crédito por el total con un
cliente y una fecha de vencimiento. En **Finanzas → Cuentas por cobrar** puede
consultarse el saldo y registrarse abonos. Los cobros en efectivo requieren un
turno abierto y se incluyen en su cierre. Finanzas puede registrar medios sin
efectivo. Auditoría dispone de acceso de lectura. Ejecuta `setup_roles` después
de migrar una base existente.

Las devoluciones a crédito reducen el saldo y permiten reembolsar abonos ya
cobrados cuando el importe de la devolución supera ese saldo. El comprobante
distingue ambos importes.

**Cuentas por cobrar** y **Cuentas por pagar** muestran los saldos pendientes
a la fecha actual de Santo Domingo. Los rangos son al día, 1 a 30 días,
31 a 60 días, 61 a 90 días y más de 90 días de atraso. La búsqueda limita el
resumen a las cuentas coincidentes. El filtro de antigüedad permite consultar
el detalle de un rango.

## Despliegue

### PostgreSQL en Supabase

Usa un esquema privado `novaerp` para las tablas de Django. En el proyecto de
Supabase, crea el esquema y limita su acceso desde los roles de la API.

```sql
CREATE SCHEMA IF NOT EXISTS novaerp;
REVOKE ALL ON SCHEMA novaerp FROM PUBLIC, anon, authenticated, service_role;
```

En **Connect → Session pooler**, obtén la URI PostgreSQL. Para producción,
usa un rol dedicado con acceso al esquema y permisos para las migraciones.
Guarda la URI en `DATABASE_URL` en Render y configura
`NOVAERP_DB_SCHEMA=novaerp`. Django establece el esquema en cada conexión.
Puedes usar `sslmode=verify-full` con el certificado CA de Supabase.

### Django en Render

- Configura `DJANGO_DEBUG=0`, `DJANGO_SECRET_KEY`, `NOVAERP_MFA_KEY`
  y `NOVAERP_EDGE_SECRET` como variables de entorno del servidor. Genera
  una clave Fernet con `Fernet.generate_key().decode("ascii")` y conserva
  una copia protegida para recuperar los autenticadores.
- Usa el hostname de Render en `DJANGO_ALLOWED_HOSTS` y la URL pública HTTPS
  de Pages en `DJANGO_TRUSTED_ORIGINS`.
- Instala el archivo `backend/requirements.txt`. Ejecuta
  `python backend/manage.py migrate` y `python backend/manage.py setup_roles`
  una vez por despliegue antes de iniciar la nueva versión. Inicia el servicio con
  `gunicorn --chdir backend wsgi:application`.
- Antes de abrir el sistema, crea un superusuario y activa su autenticador en
  el primer inicio de sesión. Guarda los códigos de respaldo fuera del navegador.
- Configura `GEMINI_API_KEY` solo en Django si habilitas el asistente. Usa
  una clave nueva si la anterior fue compartida.
- Ejecuta `python backend/manage.py prune_rate_windows` periódicamente
  para eliminar contadores vencidos y `python backend/manage.py clearsessions`
  para retirar sesiones expiradas.

### React en Cloudflare Pages

Configura `frontend` como directorio raíz, `pnpm build` como comando y
`dist` como salida. La Pages Function reenvía `/api` a
`NOVAERP_API_ORIGIN` (la URL HTTPS de Render). Configura el mismo
`NOVAERP_EDGE_SECRET` como secreto de la función y del servidor Django.
El frontend accede a los datos mediante la API de Django.

Antes de operar, guarda una copia de PostgreSQL en almacenamiento privado y
prueba restaurarla en una base aislada. Puedes exportar el esquema con
`pg_dump --format=custom --schema=novaerp` usando las credenciales de PostgreSQL
de forma segura. Guarda la copia y las claves del servidor por separado.

El catálogo es compartido y los turnos son por cajero. Depósitos y
transferencias entran como pendientes. Finanzas puede confirmarlos en
**Conciliación** después de comprobar el monto acreditado y la referencia
bancaria. El cierre de turno conserva el estado de los pagos al momento de
cerrar. **Reportes** agrupa las ventas por fecha de Santo Domingo, muestra el
estado actual de sus pagos y permite imprimir o descargar el resumen en CSV.

En **Clientes** puedes registrar y buscar personas o empresas. Supervisión
también puede editar sus fichas. En **Cotizaciones** puedes preparar una oferta
con vigencia, imprimirla y llevarla a caja. El cobro conserva los precios e
impuestos cotizados y verifica que la mercancía esté disponible. Ejecuta
`setup_roles` después de migrar una base existente para conceder los nuevos
permisos a los grupos iniciales.

En **Proveedores** puedes registrar y revisar fichas. En **Compras** puedes
crear órdenes con costos unitarios y registrar entregas parciales. Compras
emite órdenes, Inventario recibe mercancía y Supervisión puede hacer ambas
operaciones. En **Inventario → Movimientos** puedes consultar el saldo inicial,
las entradas por recepción y las salidas por venta, con su origen y saldo.
Al migrar una base existente, el historial comienza con el saldo que tenga
cada producto en ese momento.

Desde **Movimientos**, Inventario puede registrar un conteo físico con su
motivo. Supervisión puede revisar las diferencias y aplicar el ajuste. Si
se registra una salida o entrada después del conteo, el sistema solicita un
conteo nuevo para ajustar el saldo. Cada ajuste aplicado aparece en el
historial con su conteo de origen y la persona que lo aprobó.

En **Caja**, puedes escribir el SKU o escanear con un lector que funcione
como teclado y envíe Enter. **Escanear con cámara** agrega el producto en
la misma pantalla de caja. La cámara requiere un origen seguro y permiso
del navegador. Desde el celular, abre la aplicación mediante HTTPS.
Al cobrar en efectivo, puedes indicar cuánto entregó el cliente y ver el
cambio antes de finalizar. El ticket conserva ambos importes y el cierre
de caja toma únicamente el monto neto del pago.

Los tickets de venta y comprobantes de devolución ofrecen papel térmico de
58 u 80 mm. Las cotizaciones, cierres y reportes usan tamaño Carta. Abre el
PDF para imprimirlo desde el visor o usa **Descargar PDF** para guardar el
archivo.

Sucursales y emparejamiento entre celular y PC quedan para entregas posteriores.

En **Ventas → Ver ticket → Devoluciones y anulaciones**, Supervisión puede registrar
devoluciones con un turno abierto, indicar los productos que regresan a
existencias y asignar el importe a pagos confirmados de la venta. Para tarjeta,
depósito y transferencia, se registra la referencia del reembolso efectuado
fuera de NovaERP. El historial permite consultar e imprimir el comprobante
interno. El arqueo descuenta el efectivo reembolsado en el turno que
registra la devolución. El reporte usa la fecha de la devolución.

**Preparar anulación total** revierte lo que quede de una venta con depósitos
o transferencias pendientes. El saldo pendiente desaparece de la cola por
conciliar y queda visible en el filtro **Anulados**. Las ventas mixtas
distinguen ese saldo del reembolso correspondiente a pagos confirmados.

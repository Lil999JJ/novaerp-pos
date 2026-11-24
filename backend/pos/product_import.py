import csv
from decimal import InvalidOperation
from io import StringIO

from django.db import IntegrityError, transaction
from django.db.models import Q
from django.http import JsonResponse

from .models import Product, StockMovement
from .views import body, endpoint, error, product_fields


REQUIRED_COLUMNS = {"sku", "nombre", "precio"}
OPTIONAL_COLUMNS = {"codigo_barras", "itbis", "stock"}
MAX_ROWS = 200


def parse_products(text):
    if not isinstance(text, str) or not text or len(text.encode("utf-8")) > 48 * 1024:
        raise ValueError("Selecciona un CSV de hasta 48 KB.")
    text = text.removeprefix("\ufeff")
    first_line = text.partition("\n")[0]
    reader = csv.reader(StringIO(text, newline=""), delimiter=";" if ";" in first_line else ",", strict=True)
    headers = [column.strip().casefold() for column in next(reader, [])]
    if len(headers) != len(set(headers)) or not REQUIRED_COLUMNS <= set(headers) <= REQUIRED_COLUMNS | OPTIONAL_COLUMNS:
        raise ValueError("Usa las columnas sku, nombre y precio. Puedes incluir codigo_barras, itbis y stock.")

    rows, errors = [], []
    seen_skus, seen_barcodes = set(), set()
    line = reader.line_num + 1
    for values in reader:
        row_number, line = line, reader.line_num + 1
        if not any(value.strip() for value in values):
            continue
        if len(rows) + len(errors) >= MAX_ROWS:
            raise ValueError(f"Divide el archivo en lotes de hasta {MAX_ROWS} productos.")
        try:
            if len(values) != len(headers):
                raise ValueError("El número de columnas es distinto al encabezado.")
            row = dict(zip(headers, (value.strip() for value in values)))
            stock = row.get("stock") or "0"
            if not stock.isascii() or not stock.isdecimal() or len(stock) > 7 or int(stock) > 1_000_000:
                raise ValueError("El stock inicial debe ser un entero entre 0 y 1,000,000.")
            fields = product_fields({
                "sku": row["sku"], "name": row["nombre"], "barcode": row.get("codigo_barras", ""),
                "price": row["precio"].replace(",", "."), "tax_rate": (row.get("itbis") or "0").replace(",", "."),
            })
            sku, barcode = fields["sku"], fields["barcode"]
            if sku in seen_skus or (barcode and barcode in seen_barcodes):
                raise ValueError("El SKU o código de barras se repite en el archivo.")
            seen_skus.add(sku)
            if barcode:
                seen_barcodes.add(barcode)
            rows.append({"line": row_number, "stock": int(stock), **fields})
        except ValueError as exc:
            errors.append({"line": row_number, "message": str(exc)})
        except InvalidOperation:
            errors.append({"line": row_number, "message": "Revisa el precio y el porcentaje de ITBIS."})

    if not rows and not errors:
        raise ValueError("El archivo no contiene productos.")
    existing = list(Product.objects.filter(Q(sku__in=seen_skus) | Q(barcode__in=seen_barcodes)).values("sku", "barcode"))
    used_skus = {product["sku"] for product in existing}
    used_barcodes = {product["barcode"] for product in existing if product["barcode"]}
    valid = []
    for row in rows:
        if row["sku"] in used_skus or row["barcode"] in used_barcodes:
            errors.append({"line": row["line"], "message": "Ya existe un producto con ese SKU o código de barras."})
        else:
            valid.append(row)
    return valid, sorted(errors, key=lambda entry: entry["line"])


@endpoint("POST")
def import_products(request):
    if not request.user.has_perm("pos.add_product"):
        return error("No tienes permiso para importar productos.", 403)
    data = body(request)
    action = data.get("action")
    if action not in ("preview", "commit"):
        return error("Selecciona una acción válida para importar.")
    try:
        rows, errors = parse_products(data.get("csv"))
    except csv.Error:
        return error("El formato del CSV es inválido. Revisa las comillas y las columnas.")
    except ValueError as exc:
        return error(str(exc))
    if action == "preview":
        return JsonResponse({"products": rows, "errors": errors})
    if errors:
        return JsonResponse({"error": "Corrige las filas indicadas antes de importar.", "errors": errors}, status=409)

    try:
        with transaction.atomic():
            products = Product.objects.bulk_create([
                Product(**{key: value for key, value in row.items() if key != "line"}) for row in rows
            ])
            StockMovement.objects.bulk_create([
                StockMovement(product=product, actor=request.user, kind=StockMovement.Kind.OPENING,
                              delta=product.stock, balance=product.stock)
                for product in products if product.stock
            ])
    except IntegrityError:
        return error("El catálogo cambió durante la importación. Revisa el archivo nuevamente.", 409)
    return JsonResponse({"imported": len(products)}, status=201)

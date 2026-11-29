from django.conf import settings
from django.db import models
from django.db.models import F, Q


class UserSessionVersion(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, primary_key=True)
    version = models.UUIDField(editable=False)


class RateWindow(models.Model):
    key = models.CharField(primary_key=True, max_length=64)
    attempts = models.PositiveIntegerField(default=1)
    expires_at = models.DateTimeField(db_index=True)


class PasswordRecovery(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, primary_key=True)
    token_digest = models.CharField(max_length=64, editable=False)
    expires_at = models.DateTimeField()


class AdministratorMFA(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, primary_key=True)
    encrypted_secret = models.BinaryField()
    last_step = models.BigIntegerField()
    backup_digests = models.JSONField(default=list)
    failed_attempts = models.PositiveSmallIntegerField(default=0)
    locked_until = models.DateTimeField(null=True)


class AuditEvent(models.Model):
    class Action(models.TextChoices):
        ACCOUNT_CREATED = "account_created", "Cuenta creada"
        ROLES_CHANGED = "roles_changed", "Roles modificados"
        ACCOUNT_ACTIVATED = "account_activated", "Cuenta reactivada"
        ACCOUNT_DEACTIVATED = "account_deactivated", "Cuenta desactivada"
        SESSIONS_REVOKED = "sessions_revoked", "Sesiones revocadas"
        RECOVERY_ISSUED = "recovery_issued", "Enlace de recuperación generado"
        PASSWORD_RECOVERED = "password_recovered", "Contraseña restablecida mediante enlace"
        MFA_ENABLED = "mfa_enabled", "MFA activado"
        MFA_RESET = "mfa_reset", "MFA restablecido desde la consola"
        SALE_RETURNED = "sale_returned", "Devolución registrada"
        PAYMENT_VOIDED = "payment_voided", "Anulación de venta con pago pendiente"
        PAYMENT_RECONCILED = "payment_reconciled", "Pago conciliado"
        STOCK_ADJUSTED = "stock_adjusted", "Ajuste de existencias aplicado"
        PAYABLE_CREATED = "payable_created", "Cuenta por pagar registrada"
        PAYABLE_PAYMENT = "payable_payment", "Abono a proveedor registrado"
        CREDIT_SALE = "credit_sale", "Venta a crédito registrada"
        RECEIVABLE_PAYMENT = "receivable_payment", "Abono de cliente registrado"
        PURCHASE_RETURNED = "purchase_returned", "Devolución a proveedor registrada"
        SUPPLIER_CREDIT = "supplier_credit", "Nota de crédito de proveedor aplicada"

    occurred_at = models.DateTimeField(auto_now_add=True, db_index=True)
    action = models.CharField(max_length=24, choices=Action.choices)
    actor_user_id = models.PositiveBigIntegerField(null=True)
    actor_username = models.CharField(max_length=150, blank=True)
    subject_id = models.PositiveBigIntegerField()
    subject_label = models.CharField(max_length=150)
    detail = models.CharField(max_length=450, blank=True)

    class Meta:
        indexes = [models.Index(fields=["action", "-id"], name="audit_action_recent_idx")]


class Product(models.Model):
    sku = models.CharField(max_length=48, unique=True)
    name = models.CharField(max_length=140)
    barcode = models.CharField(max_length=48, unique=True, null=True, blank=True)
    price = models.DecimalField(max_digits=12, decimal_places=2)
    tax_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    stock = models.PositiveIntegerField(default=0)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["name", "id"]
        constraints = [
            models.CheckConstraint(condition=Q(price__gt=0), name="positive_price"),
            models.CheckConstraint(
                condition=Q(tax_rate__gte=0, tax_rate__lte=100), name="valid_tax_rate",
            ),
        ]


class Shift(models.Model):
    cashier = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    opened_at = models.DateTimeField(auto_now_add=True)
    opening_cash = models.DecimalField(max_digits=12, decimal_places=2)
    closed_at = models.DateTimeField(null=True)
    counted_cash = models.DecimalField(max_digits=12, decimal_places=2, null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["cashier"], condition=Q(closed_at__isnull=True), name="unique_open_shift",
            ),
        ]


class CashMovement(models.Model):
    class Direction(models.TextChoices):
        IN = "in", "Entrada"
        OUT = "out", "Salida"

    shift = models.ForeignKey(Shift, on_delete=models.PROTECT, related_name="cash_movements", db_index=False)
    reference = models.UUIDField(editable=False)
    direction = models.CharField(max_length=3, choices=Direction.choices)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    reason = models.CharField(max_length=180)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["shift", "reference"], name="unique_shift_cash_reference"),
            models.CheckConstraint(condition=Q(amount__gt=0), name="positive_cash_movement_amount"),
            models.CheckConstraint(condition=Q(direction__in=["in", "out"]), name="valid_cash_movement_direction"),
        ]


class Customer(models.Model):
    name = models.CharField(max_length=140)
    document = models.CharField(max_length=11, unique=True, null=True, blank=True)
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=32, blank=True)

    class Meta:
        ordering = ["name", "id"]


class Quote(models.Model):
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT)
    customer_name = models.CharField(max_length=140)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_on = models.DateField()
    subtotal = models.DecimalField(max_digits=12, decimal_places=2)
    tax = models.DecimalField(max_digits=12, decimal_places=2)
    total = models.DecimalField(max_digits=12, decimal_places=2)


class QuoteLine(models.Model):
    quote = models.ForeignKey(Quote, related_name="lines", on_delete=models.PROTECT)
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    name = models.CharField(max_length=140)
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    quantity = models.PositiveIntegerField()
    tax = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["quote", "product"], name="unique_quote_product"),
            models.CheckConstraint(condition=Q(quantity__gt=0), name="positive_quote_quantity"),
        ]


class Sale(models.Model):
    shift = models.ForeignKey(Shift, on_delete=models.PROTECT)
    reference = models.UUIDField(unique=True, editable=False)
    fingerprint = models.CharField(max_length=64, editable=False)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    quote = models.OneToOneField(Quote, on_delete=models.PROTECT, null=True, blank=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, null=True, blank=True)
    customer_name = models.CharField(max_length=140, blank=True)
    subtotal = models.DecimalField(max_digits=12, decimal_places=2)
    tax = models.DecimalField(max_digits=12, decimal_places=2)
    total = models.DecimalField(max_digits=12, decimal_places=2)


class SaleLine(models.Model):
    sale = models.ForeignKey(Sale, related_name="lines", on_delete=models.PROTECT)
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    name = models.CharField(max_length=140)
    quantity = models.PositiveIntegerField()
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    tax = models.DecimalField(max_digits=12, decimal_places=2)


class Payment(models.Model):
    class Method(models.TextChoices):
        CASH = "cash", "Efectivo"
        CARD = "card", "Tarjeta"
        DEPOSIT = "deposit", "Depósito"
        TRANSFER = "transfer", "Transferencia"

    sale = models.ForeignKey(Sale, related_name="payments", on_delete=models.PROTECT)
    method = models.CharField(max_length=12, choices=Method.choices)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    reference = models.CharField(max_length=80, blank=True)
    pending = models.BooleanField(default=False)
    cash_received = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    class Meta:
        indexes = [
            models.Index(fields=["-id"], condition=Q(pending=True), name="pending_payment_queue"),
        ]
        constraints = [
            models.CheckConstraint(
                condition=Q(cash_received__isnull=True) | Q(method="cash", cash_received__gte=F("amount")),
                name="valid_payment_cash_received",
            ),
        ]


class PaymentReconciliation(models.Model):
    payment = models.OneToOneField(
        Payment, on_delete=models.PROTECT, related_name="reconciliation",
    )
    confirmed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    confirmed_at = models.DateTimeField(auto_now_add=True)
    bank_account = models.CharField(max_length=100)
    bank_reference = models.CharField(max_length=80)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["bank_account", "bank_reference"], name="unique_bank_reference"),
        ]


class SaleReturn(models.Model):
    # Gross return value for credit sales, including any amount refunded from collections.
    credit_cents = models.PositiveBigIntegerField(default=0)
    sale = models.ForeignKey(Sale, related_name="returns", on_delete=models.PROTECT)
    shift = models.ForeignKey(Shift, on_delete=models.PROTECT)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    reference = models.UUIDField(unique=True, editable=False)
    fingerprint = models.CharField(max_length=64, editable=False)
    reason = models.CharField(max_length=240)
    subtotal = models.DecimalField(max_digits=12, decimal_places=2)
    tax = models.DecimalField(max_digits=12, decimal_places=2)
    total = models.DecimalField(max_digits=12, decimal_places=2)


class CustomerReceivable(models.Model):
    sale = models.OneToOneField(Sale, on_delete=models.PROTECT, related_name="receivable")
    amount_cents = models.PositiveBigIntegerField()
    due_on = models.DateField(db_index=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=Q(amount_cents__gt=0), name="positive_customer_receivable")]


class CustomerReceivablePayment(models.Model):
    receivable = models.ForeignKey(CustomerReceivable, on_delete=models.PROTECT, related_name="payments", db_index=False)
    shift = models.ForeignKey(Shift, null=True, on_delete=models.PROTECT, related_name="customer_collections")
    request_id = models.UUIDField(editable=False)
    amount_cents = models.PositiveBigIntegerField()
    method = models.CharField(max_length=12, choices=Payment.Method.choices)
    reference = models.CharField(max_length=80, blank=True)
    paid_on = models.DateField()
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(amount_cents__gt=0), name="positive_customer_collection"),
            models.CheckConstraint(condition=Q(method="cash", shift__isnull=False) | (~Q(method="cash") & Q(shift__isnull=True)),
                                   name="cash_collection_requires_shift"),
            models.UniqueConstraint(fields=["receivable", "request_id"], name="unique_customer_payment_request"),
        ]


class CustomerCollectionRefund(models.Model):
    sale_return = models.ForeignKey(SaleReturn, on_delete=models.PROTECT, related_name="collection_refunds", db_index=False)
    payment = models.ForeignKey(CustomerReceivablePayment, on_delete=models.PROTECT, related_name="refunds")
    amount_cents = models.PositiveBigIntegerField()
    reference = models.CharField(max_length=80, blank=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(amount_cents__gt=0), name="positive_collection_refund"),
            models.UniqueConstraint(fields=["sale_return", "payment"], name="unique_return_collection"),
            models.UniqueConstraint(
                fields=["payment", "reference"], condition=~Q(reference=""), name="unique_collection_refund_ref",
            ),
        ]


class ReturnLine(models.Model):
    sale_return = models.ForeignKey(SaleReturn, related_name="lines", on_delete=models.PROTECT)
    original = models.ForeignKey(SaleLine, on_delete=models.PROTECT)
    quantity = models.PositiveIntegerField()
    tax = models.DecimalField(max_digits=12, decimal_places=2)
    restock = models.BooleanField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["sale_return", "original"], name="unique_return_line"),
            models.CheckConstraint(condition=Q(quantity__gt=0), name="positive_return_quantity"),
        ]


class ReturnPayment(models.Model):
    sale_return = models.ForeignKey(SaleReturn, related_name="payments", on_delete=models.PROTECT)
    original = models.ForeignKey(Payment, on_delete=models.PROTECT)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    reference = models.CharField(max_length=80, blank=True)
    voided = models.BooleanField(default=False)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["sale_return", "original"], name="unique_return_payment"),
            models.UniqueConstraint(
                fields=["original", "reference"], condition=~Q(reference=""), name="unique_refund_reference",
            ),
            models.CheckConstraint(condition=Q(amount__gt=0), name="positive_return_amount"),
            models.UniqueConstraint(fields=["original"], condition=Q(voided=True), name="unique_payment_void"),
            models.CheckConstraint(condition=Q(voided=False) | Q(reference=""), name="void_without_refund_reference"),
        ]


class Supplier(models.Model):
    name = models.CharField(max_length=140)
    document = models.CharField(max_length=11, unique=True, null=True, blank=True)
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=32, blank=True)

    class Meta:
        ordering = ["name", "id"]


class PurchaseOrder(models.Model):
    class Status(models.TextChoices):
        OPEN = "open", "Pendiente"
        PARTIAL = "partial", "Parcial"
        RECEIVED = "received", "Recibida"

    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT)
    supplier_name = models.CharField(max_length=140)
    supplier_invoice_number = models.CharField(max_length=80, blank=True, default="")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.OPEN)
    total = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        constraints = [models.UniqueConstraint(
            fields=["supplier", "supplier_invoice_number"], condition=~Q(supplier_invoice_number=""),
            name="unique_invoice_number_per_supplier",
        )]


class SupplierPayable(models.Model):
    order = models.OneToOneField(PurchaseOrder, on_delete=models.PROTECT, related_name="payable")
    amount_cents = models.PositiveBigIntegerField()
    due_on = models.DateField(db_index=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=Q(amount_cents__gt=0), name="positive_supplier_payable")]


class SupplierPayablePayment(models.Model):
    payable = models.ForeignKey(SupplierPayable, on_delete=models.PROTECT, related_name="payments", db_index=False)
    request_id = models.UUIDField(editable=False)
    amount_cents = models.PositiveBigIntegerField()
    method = models.CharField(max_length=12, choices=Payment.Method.choices)
    reference = models.CharField(max_length=80, blank=True)
    paid_on = models.DateField()
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(amount_cents__gt=0), name="positive_supplier_payable_payment"),
            models.UniqueConstraint(fields=["payable", "request_id"], name="unique_supplier_payment_request"),
        ]


class PurchaseOrderLine(models.Model):
    order = models.ForeignKey(PurchaseOrder, related_name="lines", on_delete=models.PROTECT)
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    name = models.CharField(max_length=140)
    quantity = models.PositiveIntegerField()
    received = models.PositiveIntegerField(default=0)
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["order", "product"], name="unique_order_product"),
            models.CheckConstraint(
                condition=Q(quantity__gt=0, received__lte=F("quantity"), unit_cost__gt=0),
                name="valid_purchase_line",
            ),
        ]


class PurchaseReceipt(models.Model):
    order = models.ForeignKey(PurchaseOrder, related_name="receipts", on_delete=models.PROTECT)
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)
    reference = models.UUIDField(unique=True, editable=False)
    fingerprint = models.CharField(max_length=64, editable=False)
    delivery_note = models.CharField(max_length=80, blank=True)


class PurchaseReturn(models.Model):
    order = models.ForeignKey(PurchaseOrder, related_name="supplier_returns", on_delete=models.PROTECT)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)
    reference = models.UUIDField(unique=True, editable=False)
    fingerprint = models.CharField(max_length=64, editable=False)
    reason = models.CharField(max_length=240)


class SupplierCreditNote(models.Model):
    purchase_return = models.OneToOneField(PurchaseReturn, related_name="credit_note", on_delete=models.PROTECT)
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, db_index=False)
    reference = models.CharField(max_length=80)
    amount_cents = models.PositiveBigIntegerField()
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(amount_cents__gt=0), name="positive_supplier_credit"),
            models.UniqueConstraint(fields=["supplier", "reference"], name="unique_supplier_credit_reference"),
        ]


class StockCount(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pendiente"
        MATCHED = "matched", "Sin diferencia"
        APPLIED = "applied", "Aplicado"
        REJECTED = "rejected", "Rechazado"
        STALE = "stale", "Desactualizado"

    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    reference = models.UUIDField(unique=True, editable=False)
    expected_stock = models.PositiveIntegerField()
    expected_movement_id = models.PositiveBigIntegerField(null=True)
    counted_stock = models.PositiveIntegerField()
    reason = models.CharField(max_length=240)
    status = models.CharField(max_length=12, choices=Status.choices)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, related_name="+",
    )
    reviewed_at = models.DateTimeField(null=True)

    class Meta:
        indexes = [models.Index(fields=["product", "-id"], name="stock_count_product_recent")]
        constraints = [
            models.CheckConstraint(
                condition=(
                    Q(status="matched", expected_stock=F("counted_stock"))
                    | (~Q(expected_stock=F("counted_stock")) & Q(
                        status__in=["pending", "applied", "rejected", "stale"],
                    ))
                ),
                name="stock_count_difference",
            ),
            models.CheckConstraint(
                condition=(
                    Q(status__in=["pending", "matched"], reviewed_at__isnull=True, reviewed_by__isnull=True)
                    | Q(status__in=["applied", "rejected", "stale"], reviewed_at__isnull=False, reviewed_by__isnull=False)
                ),
                name="stock_count_review",
            ),
        ]


class StockMovement(models.Model):
    class Kind(models.TextChoices):
        OPENING = "opening", "Saldo inicial"
        SALE = "sale", "Venta"
        RECEIPT = "receipt", "Recepción de compra"
        ADJUSTMENT = "adjustment", "Ajuste por conteo"
        RETURN = "return", "Devolución"
        SUPPLIER_OUT = "supplier_out", "Devolución a proveedor"

    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    kind = models.CharField(max_length=12, choices=Kind.choices)
    delta = models.IntegerField()
    balance = models.PositiveIntegerField()
    sale = models.ForeignKey(Sale, on_delete=models.PROTECT, null=True)
    receipt = models.ForeignKey(PurchaseReceipt, on_delete=models.PROTECT, null=True)
    stock_count = models.OneToOneField(StockCount, on_delete=models.PROTECT, null=True)
    return_line = models.OneToOneField(ReturnLine, on_delete=models.PROTECT, null=True)
    purchase_return = models.ForeignKey(PurchaseReturn, on_delete=models.PROTECT, null=True, db_index=False)

    class Meta:
        indexes = [models.Index(fields=["product", "-id"], name="stock_product_recent")]
        constraints = [
            models.CheckConstraint(
                condition=(
                    (Q(purchase_return__isnull=True) & ((Q(return_line__isnull=True) & (
                        Q(kind="opening", delta__gt=0, sale__isnull=True, receipt__isnull=True, stock_count__isnull=True)
                        | Q(kind="sale", delta__lt=0, sale__isnull=False, receipt__isnull=True, stock_count__isnull=True)
                        | Q(kind="receipt", delta__gt=0, sale__isnull=True, receipt__isnull=False, stock_count__isnull=True)
                        | (Q(kind="adjustment", sale__isnull=True, receipt__isnull=True, stock_count__isnull=False) & ~Q(delta=0))
                    ))
                    | Q(kind="return", delta__gt=0, sale__isnull=True, receipt__isnull=True,
                        stock_count__isnull=True, return_line__isnull=False)))
                    | Q(kind="supplier_out", delta__lt=0, sale__isnull=True, receipt__isnull=True,
                        stock_count__isnull=True, return_line__isnull=True, purchase_return__isnull=False)
                ),
                name="valid_stock_movement",
            ),
            models.UniqueConstraint(
                fields=["sale", "product"], condition=Q(sale__isnull=False), name="unique_sale_stock",
            ),
            models.UniqueConstraint(
                fields=["receipt", "product"], condition=Q(receipt__isnull=False), name="unique_receipt_stock",
            ),
            models.UniqueConstraint(fields=["purchase_return", "product"], name="unique_purchase_return_stock"),
        ]

class ServiceClient(models.Model):
    customer = models.OneToOneField(Customer, on_delete=models.PROTECT)
    user = models.OneToOneField(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT)
    address = models.CharField(max_length=250, blank=True)
    active = models.BooleanField(default=True)


class ServiceEmployee(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    specialty = models.CharField(max_length=140)
    available = models.BooleanField(default=True)


class Service(models.Model):
    name = models.CharField(max_length=140, unique=True)
    description = models.TextField(blank=True)
    price = models.DecimalField(max_digits=12, decimal_places=2)


class ServiceRequest(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pendiente"
        WORKING = "working", "En proceso"
        WAITING = "waiting", "En espera"
        DONE = "done", "Finalizada"

    class Priority(models.TextChoices):
        LOW = "low", "Baja"
        NORMAL = "normal", "Normal"
        HIGH = "high", "Alta"

    client = models.ForeignKey(ServiceClient, on_delete=models.PROTECT)
    service = models.ForeignKey(Service, on_delete=models.PROTECT)
    employee = models.ForeignKey(ServiceEmployee, null=True, blank=True, on_delete=models.PROTECT)
    description = models.TextField()
    priority = models.CharField(max_length=10, choices=Priority.choices)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    created_at = models.DateTimeField(auto_now_add=True)


class ServiceStatusHistory(models.Model):
    request = models.ForeignKey(ServiceRequest, related_name="history", on_delete=models.PROTECT)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    previous = models.CharField(max_length=10, choices=ServiceRequest.Status.choices, blank=True)
    current = models.CharField(max_length=10, choices=ServiceRequest.Status.choices)
    created_at = models.DateTimeField(auto_now_add=True)

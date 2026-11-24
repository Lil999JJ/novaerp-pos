PURCHASING = ["view_purchaseorder", "view_stockmovement"]
PURCHASING_WRITE = ["view_supplier", "add_purchaseorder", "add_supplier", "change_supplier"]
FINANCE = ["view_sale", "view_paymentreconciliation"]
PAYABLES = ["view_supplierpayable", "add_supplierpayable", "add_supplierpayablepayment", "add_suppliercreditnote"]
RECEIVABLES = ["view_customerreceivable", "add_customerreceivablepayment"]

ROLE_PERMISSIONS = {
    "Caja": ["add_sale", "view_customer", "add_customer", "view_quote", "add_quote"],
    "Inventario": ["add_product", "change_product", "add_purchasereceipt", "view_stockcount", "add_stockcount", *PURCHASING],
    "Compras": [*PURCHASING, *PURCHASING_WRITE],
    "Finanzas": [*FINANCE, "add_paymentreconciliation", *PAYABLES, *RECEIVABLES],
    "Supervisión": [
        "add_sale", "add_product", "change_product", "view_sale", "view_customer", "add_customer",
        "change_customer", "view_quote", "add_quote", "add_purchasereceipt",
        "view_paymentreconciliation", "view_stockcount", "add_stockcount", "change_stockcount",
        "add_salereturn", "view_shift", *PURCHASING, *PURCHASING_WRITE, *PAYABLES, *RECEIVABLES,
        "add_customerreceivable", "add_purchasereturn",
    ],
    "Auditoría": [*FINANCE, "view_quote", "view_stockcount", "view_auditevent", "view_supplierpayable",
                   "view_customerreceivable", *PURCHASING],
}

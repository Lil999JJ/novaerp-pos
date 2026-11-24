from django.urls import path

from pos import finance, inventory, purchasing, returns, views

urlpatterns = [
    path("api/session/", views.session),
    path("api/login/", views.sign_in),
    path("api/logout/", views.sign_out),
    path("api/products/", views.products),
    path("api/products/<int:product_id>/", views.product_detail),
    path("api/shift/", views.shift),
    path("api/shift/movements/", views.cash_movement),
    path("api/shift-closings/", views.shift_closings),
    path("api/shift-closings/<int:shift_id>/", views.shift_closing_detail),
    path("api/sales/", views.sales),
    path("api/sales/<int:sale_id>/", views.sale_detail),
    path("api/sales/<int:sale_id>/returns/", returns.sale_returns),
    path("api/sales/<int:sale_id>/returns/<int:return_id>/", returns.return_detail),
    path("api/customers/", views.customers),
    path("api/customers/<int:customer_id>/", views.customer_detail),
    path("api/quotes/", views.quotes),
    path("api/quotes/<int:quote_id>/", views.quote_detail),
    path("api/suppliers/", purchasing.suppliers),
    path("api/suppliers/<int:supplier_id>/", purchasing.supplier_detail),
    path("api/purchases/", purchasing.orders),
    path("api/purchases/<int:order_id>/", purchasing.order_detail),
    path("api/purchases/<int:order_id>/receive/", purchasing.receive_order),
    path("api/products/<int:product_id>/movements/", inventory.stock_movements),
    path("api/products/<int:product_id>/counts/", inventory.stock_counts),
    path("api/products/<int:product_id>/counts/<int:count_id>/", inventory.review_count),
    path("api/reconciliation/", finance.reconciliation_queue),
    path("api/reconciliation/<int:payment_id>/", finance.confirm_payment),
    path("api/reports/sales/", finance.sales_report),
]

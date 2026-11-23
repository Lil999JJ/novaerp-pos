from django.urls import path

from pos import views

urlpatterns = [
    path("api/session/", views.session),
    path("api/login/", views.sign_in),
    path("api/logout/", views.sign_out),
    path("api/products/", views.products),
    path("api/shift/", views.shift),
    path("api/sales/", views.sales),
    path("api/sales/<int:sale_id>/", views.sale_detail),
    path("api/customers/", views.customers),
    path("api/customers/<int:customer_id>/", views.customer_detail),
    path("api/quotes/", views.quotes),
    path("api/quotes/<int:quote_id>/", views.quote_detail),
]

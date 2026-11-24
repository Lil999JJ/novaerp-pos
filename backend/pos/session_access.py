from django.contrib.auth import logout

from .models import UserSessionVersion


SESSION_VERSION_KEY = "novaerp_user_session_version"


def session_version(user_id):
    version = UserSessionVersion.objects.filter(user_id=user_id).values_list("version", flat=True).first()
    return str(version) if version else None


def enforce_session_version(get_response):
    def middleware(request):
        user = request.user
        if user.is_authenticated and request.session.get(SESSION_VERSION_KEY) != session_version(user.pk):
            logout(request)
        return get_response(request)

    return middleware

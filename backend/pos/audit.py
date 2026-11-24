from .models import AuditEvent


def record_audit(action, actor, subject_id, subject_label, detail=""):
    AuditEvent.objects.create(
        action=action, actor_user_id=actor.pk if actor else None,
        actor_username=actor.get_username() if actor else "",
        subject_id=subject_id, subject_label=subject_label, detail=detail,
    )

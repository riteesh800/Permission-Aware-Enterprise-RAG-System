from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_admin_user_readonly
from app.models.conversation import Conversation, Message
from app.models.org import Department
from app.models.user import User

router = APIRouter(prefix="/api/admin/user-queries", tags=["admin-queries"])


def _format_timestamp(ts: datetime | None) -> str | None:
    if ts is None:
        return None
    iso = ts.isoformat()
    if not iso.endswith("Z") and "+" not in iso:
        iso += "Z"
    return iso


@router.get("")
def list_user_queries(
    user_id: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=500),
    admin=Depends(get_admin_user_readonly),
    db: Session = Depends(get_db),
):
    admin_tenant = admin.tenant_id or admin.id
    query = (
        db.query(
            Message.id,
            Message.conversation_id,
            Message.content,
            Message.created_at,
            User.id.label("user_id"),
            User.full_name.label("user_name"),
            User.email.label("user_email"),
            User.unique_identifier.label("user_identifier"),
            Department.name.label("department_name"),
        )
        .join(Conversation, Message.conversation_id == Conversation.id)
        .join(User, Conversation.user_id == User.id)
        .outerjoin(Department, User.department_id == Department.id)
        .filter(
            Message.role == "user",
            User.tenant_id == admin_tenant,
        )
    )

    if user_id:
        query = query.filter(User.id == user_id)

    rows = query.order_by(Message.created_at.desc(), Message.id.desc()).limit(limit).all()

    return [
        {
            "id": row.id,
            "conversation_id": row.conversation_id,
            "user_id": row.user_id,
            "user_name": row.user_name,
            "user_email": row.user_email,
            "user_identifier": row.user_identifier,
            "department_name": row.department_name,
            "query": row.content,
            "timestamp": _format_timestamp(row.created_at),
        }
        for row in rows
    ]

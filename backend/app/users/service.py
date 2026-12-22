from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.org import Department, Group, Role, UserGroup, UserRole
from app.models.session import RefreshToken
from app.models.user import User
from app.security.crypto import generate_unique_identifier, hash_password, password_meets_policy


class UserService:
    def __init__(self, db: Session) -> None:
        self.db = db

    def _validate_department(self, department_id: str | None, tenant_id: str | None) -> None:
        if not department_id:
            return
        dept = self.db.get(Department, department_id)
        if dept is None or (tenant_id and dept.tenant_id is not None and dept.tenant_id != tenant_id):
            raise HTTPException(status_code=400, detail="Invalid department")

    def create_user(
        self,
        *,
        email: str,
        full_name: str,
        password: str,
        department_id: str | None,
        app_role: str,
        unique_identifier: str | None,
        must_change_password: bool,
        tenant_id: str | None = None,
    ) -> User:
        full_name_n = full_name.strip()
        if not full_name_n:
            raise HTTPException(status_code=400, detail="Full name is required")
        if not password_meets_policy(password):
            raise HTTPException(status_code=400, detail="Password must be 6 characters or more and contain a mix of letters and numbers")
        if app_role not in {"ADMIN", "EMPLOYEE"}:
            raise HTTPException(status_code=400, detail="Invalid role")
        if app_role == "EMPLOYEE" and not department_id:
            raise HTTPException(status_code=400, detail="Employees must belong to a department")
        self._validate_department(department_id, tenant_id)
        email_n = email.strip().lower()
        if not email_n:
            raise HTTPException(status_code=400, detail="Email is required")
        existing_user = self.db.query(User.id).filter(User.email == email_n).first()
        if existing_user is None:
            existing_user = (
                self.db.query(User.id)
                .filter(func.lower(func.trim(User.email)) == email_n)
                .first()
            )
        if existing_user is not None:
            raise HTTPException(status_code=400, detail="An employee with this email already exists")

        prefix = get_settings().company_prefix
        ident = unique_identifier or generate_unique_identifier(prefix)
        for _ in range(5):
            if self.db.query(User.id).filter(User.unique_identifier == ident).first() is None:
                break
            ident = generate_unique_identifier(prefix)

        user = User(
            unique_identifier=ident,
            email=email_n,
            full_name=full_name_n,
            password_hash=hash_password(password),
            app_role=app_role,
            tenant_id=tenant_id,
            department_id=department_id,
            must_change_password=must_change_password,
            is_active=True,
        )

        self.db.add(user)
        try:
            self.db.commit()
        except IntegrityError as exc:
            self.db.rollback()
            if self.db.query(User.id).filter(User.email == email_n).first() is not None:
                raise HTTPException(status_code=400, detail="An employee with this email already exists") from exc
            raise HTTPException(status_code=400, detail="Unable to create user") from exc
        self.db.refresh(user)
        return user

    def patch_user(self, user: User, data: dict) -> User:
        effective_role = user.app_role
        if "app_role" in data and data["app_role"] is not None:
            if data["app_role"] not in {"ADMIN", "EMPLOYEE"}:
                raise HTTPException(status_code=400, detail="Invalid role")
            effective_role = data["app_role"]

        effective_dept = data["department_id"] if "department_id" in data else user.department_id
        if effective_role == "EMPLOYEE" and not effective_dept:
            raise HTTPException(status_code=400, detail="Employees must belong to a department")
        if "department_id" in data:
            self._validate_department(data["department_id"], user.tenant_id)

        full_name_n: str | None = None
        if "full_name" in data and data["full_name"] is not None:
            full_name_n = data["full_name"].strip()
            if not full_name_n:
                raise HTTPException(status_code=400, detail="Full name is required")

        email_n: str | None = None
        if "email" in data and data["email"] is not None:
            email_n = data["email"].strip().lower()
            if not email_n:
                raise HTTPException(status_code=400, detail="Email is required")
            existing = (
                self.db.query(User.id)
                .filter(func.lower(func.trim(User.email)) == email_n, User.id != user.id)
                .first()
            )
            if existing is not None:
                raise HTTPException(status_code=400, detail="An employee with this email already exists")

        role_ids: list[str] | None = None
        if "role_ids" in data and data["role_ids"] is not None:
            role_ids = list(dict.fromkeys(data["role_ids"]))
            for rid in role_ids:
                role = self.db.get(Role, rid)
                if role is None or (user.tenant_id and role.tenant_id is not None and role.tenant_id != user.tenant_id):
                    raise HTTPException(status_code=400, detail="Invalid role")

        group_ids: list[str] | None = None
        if "group_ids" in data and data["group_ids"] is not None:
            group_ids = list(dict.fromkeys(data["group_ids"]))
            for gid in group_ids:
                group = self.db.get(Group, gid)
                if group is None or (user.tenant_id and group.tenant_id is not None and group.tenant_id != user.tenant_id):
                    raise HTTPException(status_code=400, detail="Invalid group")

        if full_name_n is not None:
            user.full_name = full_name_n
        if email_n is not None:
            user.email = email_n
        if "department_id" in data:
            user.department_id = data["department_id"]
        if "app_role" in data and data["app_role"] is not None:
            user.app_role = data["app_role"]
        if "must_change_password" in data and data["must_change_password"] is not None:
            user.must_change_password = data["must_change_password"]
        if "is_active" in data and data["is_active"] is not None:
            user.is_active = data["is_active"]
            user.permission_version += 1
            if not data["is_active"]:
                self.db.query(RefreshToken).filter(RefreshToken.user_id == user.id).update({"revoked": True})
        if role_ids is not None:
            self.db.query(UserRole).filter(UserRole.user_id == user.id).delete()
            for rid in role_ids:
                self.db.add(UserRole(user_id=user.id, role_id=rid))
            user.permission_version += 1
        if group_ids is not None:
            self.db.query(UserGroup).filter(UserGroup.user_id == user.id).delete()
            for gid in group_ids:
                self.db.add(UserGroup(user_id=user.id, group_id=gid))
            user.permission_version += 1
        try:
            self.db.commit()
        except IntegrityError as exc:
            self.db.rollback()
            raise HTTPException(status_code=400, detail="Unable to update user") from exc
        self.db.refresh(user)
        return user

    def access_summary(self, user: User) -> dict:
        from app.auth.service import AuthenticationService
        from app.authorization.service import AuthorizationService
        from app.models.document import Document
        from app.models.enums import IngestionStatus

        auth_user = AuthenticationService(self.db).to_auth_user(user)
        authz = AuthorizationService(self.db)
        query = self.db.query(Document).filter(
            Document.ingestion_status == IngestionStatus.COMPLETED.value
        )
        if user.tenant_id:
            query = query.filter(
                (Document.tenant_id == user.tenant_id) | (Document.tenant_id.is_(None))
            )
        docs = query.all()
        readable = [d.title for d in docs if authz.can_read_document(auth_user, d)]
        return {
            "department_id": user.department_id,
            "authorized_document_count": len(readable),
        }



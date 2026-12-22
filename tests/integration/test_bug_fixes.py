from __future__ import annotations

import io
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from app import database as dbmod
from app.authorization.service import AuthorizationService
from app.chunking.splitter import split_text
from app.config import get_settings
from app.ingestion.service import IngestionService
from app.models.document import Document
from app.models.enums import IngestionStatus, PrincipalType
from app.models.org import Department, Group, Role, Tenant
from app.models.otp import EmailOtp
from app.models.user import User
from app.retrieval.context import select_authorized_context_chunks
from app.retrieval.retriever import AuthorizedChunk
from tests.conftest import login, login_session


def test_delete_employee_succeeds_and_audits(app, client):
    admin = login(client, "ACME-000001")
    users = client.get("/api/admin/users", headers=admin).json()
    alice = next(u for u in users if u["unique_identifier"] == "ACME-100001")

    res = client.delete(f"/api/admin/users/{alice['id']}", headers=admin)
    assert res.status_code == 200, res.text
    assert res.json() == {"ok": True}

    remaining = [u["id"] for u in client.get("/api/admin/users", headers=admin).json()]
    assert alice["id"] not in remaining

    logs = client.get("/api/admin/audit-logs", headers=admin).json()
    assert any(log["action"] == "delete_user" and log["target"] == "Alice Engineer" for log in logs)


def test_locked_user_naive_datetime_returns_429_not_500(app, client):
    db = dbmod.SessionLocal()
    try:
        alice = db.query(User).filter(User.unique_identifier == "ACME-100001").one()
        alice.locked_until = (datetime.now(UTC) + timedelta(minutes=5)).replace(tzinfo=None)
        db.commit()
    finally:
        db.close()

    res = client.post(
        "/api/auth/login",
        json={"identifier": "ACME-100001", "password": "DevPassw0rd!x", "company_name": "ACME Corp"},
    )
    assert res.status_code == 429, res.text


def test_authorization_denies_non_searchable_even_when_completed():
    db = dbmod.SessionLocal()
    try:
        alice = db.query(User).filter(User.unique_identifier == "ACME-100001").one()
        doc = db.query(Document).filter(Document.title == "Public Company Policy").one()
        doc.is_searchable = False
        doc.ingestion_status = IngestionStatus.COMPLETED.value
        db.commit()
        db.refresh(doc)

        from app.auth.service import AuthenticationService

        auth_user = AuthenticationService(db).to_auth_user(alice)
        decision = AuthorizationService(db).decide(AuthorizationService(db).context_for(auth_user), doc)
        assert decision.allowed is False
        assert decision.reason == "not_searchable"
    finally:
        db.close()


def test_download_blocks_sibling_prefix_path_traversal(app):
    settings = get_settings()
    storage_root = Path(settings.storage_path).resolve()
    sibling_dir = storage_root.parent / (storage_root.name + "_secret")
    sibling_dir.mkdir(parents=True, exist_ok=True)
    secret_file = sibling_dir / "leak.txt"
    secret_file.write_text("TOP SECRET", encoding="utf-8")

    db = dbmod.SessionLocal()
    try:
        doc = db.query(Document).filter(Document.title == "Public Company Policy").one()
        doc.storage_path = f"../{sibling_dir.name}/leak.txt"
        db.commit()
        doc_id = doc.id
    finally:
        db.close()

    alice_client, alice_headers = login_session(app, "ACME-100001")
    res = alice_client.get(f"/api/employee/documents/{doc_id}/download", headers=alice_headers)
    assert res.status_code == 403, res.text


def test_cross_tenant_dept_role_group_rejected_and_duplicate_dept_400(app, client):
    db = dbmod.SessionLocal()
    try:
        tenant_b = Tenant(id="tenant-b-bugfix", name="Other Corp")
        dept_b = Department(id="dept-b-bugfix", tenant_id=tenant_b.id, name="SecretDept")
        role_b = Role(id="role-b-bugfix", tenant_id=tenant_b.id, name="secret-role")
        group_b = Group(id="group-b-bugfix", tenant_id=tenant_b.id, name="secret-group")
        db.add_all([tenant_b, dept_b, role_b, group_b])
        db.commit()
    finally:
        db.close()

    admin = login(client, "ACME-000001")

    dup_dept = client.post("/api/admin/org/departments", headers=admin, json={"name": "Engineering"})
    assert dup_dept.status_code == 400

    bad_create = client.post(
        "/api/admin/users",
        headers=admin,
        json={
            "email": "cross@acme.local",
            "full_name": "Cross Tenant",
            "password": "TempPassw0rd!1",
            "department_id": "dept-b-bugfix",
        },
    )
    assert bad_create.status_code == 400

    sentinel_create = client.post(
        "/api/admin/users",
        headers=admin,
        json={
            "email": "sentinel@acme.local",
            "full_name": "Sentinel",
            "password": "TempPassw0rd!1",
            "department_id": "__new__",
        },
    )
    assert sentinel_create.status_code == 400

    users = client.get("/api/admin/users", headers=admin).json()
    alice = next(u for u in users if u["unique_identifier"] == "ACME-100001")
    assert (
        client.patch(f"/api/admin/users/{alice['id']}", headers=admin, json={"department_id": "dept-b-bugfix"}).status_code
        == 400
    )
    assert (
        client.patch(f"/api/admin/users/{alice['id']}", headers=admin, json={"role_ids": ["role-b-bugfix"]}).status_code
        == 400
    )
    assert (
        client.patch(f"/api/admin/users/{alice['id']}", headers=admin, json={"group_ids": ["group-b-bugfix"]}).status_code
        == 400
    )

    # Duplicate email on patch returns 400 instead of 500
    assert (
        client.patch(f"/api/admin/users/{alice['id']}", headers=admin, json={"email": "bob@acme.local"}).status_code
        == 400
    )

    # Promote employee to admin while clearing department succeeds
    promote = client.patch(
        f"/api/admin/users/{alice['id']}",
        headers=admin,
        json={"app_role": "ADMIN", "department_id": None},
    )
    assert promote.status_code == 200, promote.text
    assert promote.json()["app_role"] == "ADMIN"
    assert promote.json()["department_id"] is None


def test_long_paragraph_chunking_does_not_double_overlap():
    words = [f"word{i}" for i in range(100)]
    text = " ".join(words)
    chunks = split_text(text, chunk_size=40, overlap=10)
    assert len(chunks) >= 3
    # Second chunk should start at word30 (overlap of 10 with chunk 0), NOT repeat word30..word39 twice
    c1_words = chunks[1].content.split()
    assert c1_words[:10] == [f"word{i}" for i in range(30, 40)]
    assert c1_words[10:20] == [f"word{i}" for i in range(40, 50)]
    assert len(c1_words) == 40


def test_indirect_object_me_does_not_inject_profile_on_unauthorized_query(client):
    alice = login(client, "ACME-100001")
    res = client.post("/api/chat", headers=alice, json={"query": "Give me the CEO salary in the finance report"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert "480000" not in body["answer"]
    assert "I don't have enough authorized information" in body["answer"]
    assert body["citations"] == []

    # Direct self-question still injects profile context
    self_res = client.post("/api/chat", headers=alice, json={"query": "Who am I?"})
    assert self_res.status_code == 200, self_res.text
    assert "Alice Engineer" in self_res.json()["answer"]


def test_context_selection_only_returns_included_chunks():
    settings = get_settings()
    big = "token " * (settings.max_context_tokens - 50)
    c1 = AuthorizedChunk("c1", "d1", "Doc 1", big, 1.0, 1, None, None)
    c2 = AuthorizedChunk("c2", "d2", "Doc 2", "extra words here " * 20, 0.9, 1, None, None)
    context, used = select_authorized_context_chunks([c1, c2], settings)
    assert "Doc 1" in context
    assert "Doc 2" not in context
    assert [c.chunk_id for c in used] == ["c1"]


def test_otp_purposes_isolated_and_failed_send_does_not_lock_out(app, client, monkeypatch):
    from app.security.crypto import hash_token

    otp_email = "owner-otp@example.com"
    assert client.post("/api/auth/register-admin/send-otp", json={"email": otp_email}).status_code == 200
    db = dbmod.SessionLocal()
    try:
        rec = db.query(EmailOtp).filter(EmailOtp.email == otp_email, EmailOtp.is_used.is_(False)).first()
        rec.otp_hash = hash_token("654321")
        db.commit()
    finally:
        db.close()

    admin_client = TestClient(app)
    reg = admin_client.post(
        "/api/auth/register-admin/verify",
        json={
            "full_name": "OTP Admin",
            "company_name": "OTP Corp",
            "email": otp_email,
            "password": "OtpPassword1!",
            "otp": "654321",
        },
    )
    assert reg.status_code == 200, reg.text
    admin_headers = {"X-CSRF-Token": admin_client.cookies.get("csrf_token")}

    # Request password reset OTP, then immediately request account deletion OTP (different purpose)
    r1 = client.post("/api/auth/forgot-password/send-otp", json={"email": otp_email})
    assert r1.status_code == 200, r1.text

    # Account deletion send-otp requires CSRF
    no_csrf = admin_client.post("/api/auth/delete-account/send-otp")
    assert no_csrf.status_code == 403

    r2 = admin_client.post("/api/auth/delete-account/send-otp", headers=admin_headers)
    assert r2.status_code == 200, r2.text

    # Password reset OTP must still be unused
    db = dbmod.SessionLocal()
    try:
        reset_otp = (
            db.query(EmailOtp)
            .filter(
                EmailOtp.email == otp_email,
                EmailOtp.purpose == "password_reset",
                EmailOtp.is_used.is_(False),
            )
            .first()
        )
        assert reset_otp is not None
    finally:
        db.close()

    # Failed delivery invalidates the unsent OTP so retry is not blocked with 429
    from app.services.email import EmailService

    def fail_send(self, to_email: str, otp_code: str) -> bool:
        raise RuntimeError("boom")

    monkeypatch.setattr(EmailService, "send_otp_email", fail_send)
    fail_res = client.post("/api/auth/register-admin/send-otp", json={"email": "retry@gmail.com"})
    assert fail_res.status_code == 500

    monkeypatch.setattr(EmailService, "send_otp_email", lambda self, to_email, otp_code: True)
    retry_res = client.post("/api/auth/register-admin/send-otp", json={"email": "retry@gmail.com"})
    assert retry_res.status_code == 200, retry_res.text


def test_reenable_failed_document_stays_failed_and_delete_cleans_file(client):
    admin = login(client, "ACME-000001")
    settings = get_settings()

    # Upload a malformed PDF that fails extraction
    bad_pdf = b"%PDF-1.4\nnot actually valid pdf content"
    upload = client.post(
        "/api/admin/documents",
        headers=admin,
        files={"file": ("broken.pdf", io.BytesIO(bad_pdf), "application/pdf")},
        data={"title": "Broken PDF", "acls_json": json.dumps([])},
    )
    assert upload.status_code == 200, upload.text
    doc_id = upload.json()["id"]
    assert upload.json()["ingestion_status"] == "FAILED"

    db = dbmod.SessionLocal()
    try:
        stored_file = Path(settings.storage_path).resolve() / db.get(Document, doc_id).storage_path
        assert stored_file.exists()
    finally:
        db.close()

    disabled = client.patch(f"/api/admin/documents/{doc_id}", headers=admin, json={"disabled": True})
    assert disabled.status_code == 200
    assert disabled.json()["ingestion_status"] == "DISABLED"

    enabled = client.patch(f"/api/admin/documents/{doc_id}", headers=admin, json={"disabled": False})
    assert enabled.status_code == 200
    assert enabled.json()["ingestion_status"] == "FAILED"
    assert enabled.json()["is_searchable"] is False

    deleted = client.delete(f"/api/admin/documents/{doc_id}", headers=admin)
    assert deleted.status_code == 200
    assert not stored_file.exists()


def test_self_delete_enterprise_cleans_all_and_clears_cookies(app):
    # Register a separate tenant and self-delete it (verifies db.flush before dept/role/group delete)
    c = TestClient(app)
    c.post("/api/auth/register-admin/send-otp", json={"email": "owner@newco.com"})
    from app.security.crypto import hash_token

    db = dbmod.SessionLocal()
    try:
        rec = db.query(EmailOtp).filter(EmailOtp.email == "owner@newco.com", EmailOtp.is_used.is_(False)).first()
        rec.otp_hash = hash_token("123456")
        db.commit()
    finally:
        db.close()

    reg = c.post(
        "/api/auth/register-admin/verify",
        json={
            "full_name": "New Owner",
            "company_name": "NewCo",
            "email": "owner@newco.com",
            "password": "OwnerPassword1!",
            "otp": "123456",
        },
    )
    assert reg.status_code == 200, reg.text
    admin_id = reg.json()["user"]["id"]
    headers = {"X-CSRF-Token": c.cookies.get("csrf_token")}

    dept = c.post("/api/admin/org/departments", headers=headers, json={"name": "Ops"}).json()
    emp = c.post(
        "/api/admin/users",
        headers=headers,
        json={
            "email": "emp@newco.com",
            "full_name": "New Emp",
            "password": "EmpPassword1!",
            "department_id": dept["id"],
        },
    )
    assert emp.status_code == 200, emp.text

    verify = c.post(
        f"/api/admin/users/{admin_id}/verify-delete",
        headers=headers,
        json={"password": "OwnerPassword1!"},
    )
    assert verify.status_code == 200, verify.text
    token = verify.json()["token"]

    deleted = c.request(
        "DELETE",
        f"/api/admin/users/{admin_id}",
        headers=headers,
        json={"token": token},
    )
    assert deleted.status_code == 200, deleted.text
    assert c.get("/api/auth/me").status_code == 401
    # Verify tenant and employee removed
    db = dbmod.SessionLocal()
    try:
        assert db.get(Tenant, admin_id) is None
        assert db.query(User).filter(User.email == "emp@newco.com").first() is None
        assert db.get(Department, dept["id"]) is None
    finally:
        db.close()


def test_ingestion_rollback_on_db_error_records_failed(monkeypatch):
    db = dbmod.SessionLocal()
    try:
        service = IngestionService(db)
        doc = service.store_and_ingest(
            filename="sample.txt",
            content_type="text/plain",
            data=b"hello world sample content",
            title="Rollback Test",
            document_type="txt",
            owner_user_id=None,
            department_id=None,
            acls=[{"principal_type": PrincipalType.PUBLIC.value, "permission": "READ"}],
        )
        assert doc.ingestion_status == IngestionStatus.COMPLETED.value

        def boom(*args, **kwargs):
            # Simulate a failed DB transaction inside ingestion
            from sqlalchemy.exc import OperationalError

            raise OperationalError("stmt", {}, Exception("db boom"))

        monkeypatch.setattr(service.vectors, "upsert_chunks", boom)
        failed = service.ingest_document(doc, b"new content", ".txt")
        assert failed.ingestion_status == IngestionStatus.FAILED.value
        assert failed.is_searchable is False
    finally:
        db.close()

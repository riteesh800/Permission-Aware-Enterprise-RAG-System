from __future__ import annotations

from datetime import UTC, datetime, timedelta

from tests.conftest import login, login_session


def _seed_conversation_message(db, user_id: str, title: str, query_text: str, answer_text: str, created_at: datetime):
    from app.models.conversation import Conversation, Message

    conv = Conversation(user_id=user_id, title=title, created_at=created_at, updated_at=created_at)
    db.add(conv)
    db.flush()
    user_msg = Message(
        conversation_id=conv.id,
        role="user",
        content=query_text,
        created_at=created_at,
    )
    assistant_msg = Message(
        conversation_id=conv.id,
        role="assistant",
        content=answer_text,
        citations_json='[{"title":"Secret Doc","source_id":"s1"}]',
        created_at=created_at + timedelta(seconds=1),
    )
    db.add(user_msg)
    db.add(assistant_msg)
    db.commit()
    return conv.id


def test_user_queries_requires_admin(app, client):
    unauth = client.get("/api/admin/user-queries")
    assert unauth.status_code == 401

    alice_client, alice_headers = login_session(app, "alice@acme.local")
    forbidden = alice_client.get("/api/admin/user-queries", headers=alice_headers)
    assert forbidden.status_code == 403


def test_admin_sees_latest_user_queries_without_answers_and_filters_by_user(app, client):
    from app.database import SessionLocal
    from app.models.user import User

    admin_headers = login(client, "ACME-000001")

    db = SessionLocal()
    try:
        alice = db.query(User).filter(User.email == "alice@acme.local").one()
        bob = db.query(User).filter(User.email == "bob@acme.local").one()
        alice_id = alice.id
        bob_id = bob.id
        base_time = datetime(2026, 12, 22, 10, 0, 0, tzinfo=UTC)

        _seed_conversation_message(
            db,
            alice_id,
            "Alice chat",
            "What is the engineering deploy process?",
            "SECRET_ANSWER_ALICE",
            base_time,
        )
        _seed_conversation_message(
            db,
            bob_id,
            "Bob chat",
            "What is the Q4 finance budget?",
            "SECRET_ANSWER_BOB",
            base_time + timedelta(minutes=5),
        )
        _seed_conversation_message(
            db,
            alice_id,
            "Alice second chat",
            "Where are architecture diagrams stored?",
            "SECRET_ANSWER_ALICE_2",
            base_time + timedelta(minutes=10),
        )
    finally:
        db.close()

    all_res = client.get("/api/admin/user-queries", headers=admin_headers)
    assert all_res.status_code == 200, all_res.text
    items = all_res.json()

    assert len(items) == 3
    # Newest first ordering
    assert [item["query"] for item in items] == [
        "Where are architecture diagrams stored?",
        "What is the Q4 finance budget?",
        "What is the engineering deploy process?",
    ]
    # Metadata present and assistant responses/citations never exposed
    assert items[0]["user_email"] == "alice@acme.local"
    assert items[1]["user_email"] == "bob@acme.local"
    assert items[0]["department_name"]
    assert items[0]["timestamp"] is not None
    raw_text = all_res.text
    assert "SECRET_ANSWER_ALICE" not in raw_text
    assert "SECRET_ANSWER_BOB" not in raw_text
    assert "Secret Doc" not in raw_text
    for item in items:
        assert "citations" not in item
        assert "citations_json" not in item
        assert "answer" not in item
        assert "role" not in item

    # Filter by single user
    alice_res = client.get(f"/api/admin/user-queries?user_id={alice_id}", headers=admin_headers)
    assert alice_res.status_code == 200
    alice_items = alice_res.json()
    assert len(alice_items) == 2
    assert all(item["user_id"] == alice_id for item in alice_items)

    # Limit parameter bounds
    limited = client.get("/api/admin/user-queries?limit=1", headers=admin_headers)
    assert limited.status_code == 200
    assert len(limited.json()) == 1
    assert limited.json()[0]["query"] == "Where are architecture diagrams stored?"

    bad_limit = client.get("/api/admin/user-queries?limit=0", headers=admin_headers)
    assert bad_limit.status_code == 400


def test_user_queries_multi_tenant_isolation(app, client):
    from app.database import SessionLocal
    from app.models.org import Department, Tenant
    from app.models.user import User
    from app.security.crypto import hash_password
    from fastapi.testclient import TestClient

    db = SessionLocal()
    try:
        alice = db.query(User).filter(User.email == "alice@acme.local").one()
        now = datetime(2026, 12, 22, 11, 0, 0, tzinfo=UTC)
        _seed_conversation_message(db, alice.id, "Tenant A", "Tenant A question", "Tenant A answer", now)

        tenant_b = Tenant(id="tenant-b-id", name="Tenant B")
        db.add(tenant_b)
        dept_b = Department(id="dept-b-id", tenant_id=tenant_b.id, name="Sales")
        db.add(dept_b)
        admin_b = User(
            id="admin-b-id",
            unique_identifier="TB-ADMIN-0001",
            email="admin@tenantb.local",
            full_name="Admin B",
            password_hash=hash_password("DevPassw0rd!x"),
            app_role="ADMIN",
            tenant_id=tenant_b.id,
            is_active=True,
            must_change_password=False,
        )
        worker_b = User(
            id="worker-b-id",
            unique_identifier="TB-EMP-0001",
            email="worker@tenantb.local",
            full_name="Worker B",
            password_hash=hash_password("DevPassw0rd!x"),
            app_role="EMPLOYEE",
            tenant_id=tenant_b.id,
            department_id=dept_b.id,
            is_active=True,
            must_change_password=False,
        )
        db.add(admin_b)
        db.add(worker_b)
        db.flush()
        _seed_conversation_message(
            db,
            worker_b.id,
            "Tenant B",
            "Tenant B confidential question",
            "Tenant B secret answer",
            now + timedelta(minutes=1),
        )
        worker_b_id = worker_b.id
    finally:
        db.close()

    # Admin A sees only Tenant A
    headers_a = login(client, "ACME-000001")
    res_a = client.get("/api/admin/user-queries", headers=headers_a)
    assert res_a.status_code == 200
    assert [i["query"] for i in res_a.json()] == ["Tenant A question"]

    # Admin A filtering by Tenant B user_id gets empty list
    cross_filter = client.get(f"/api/admin/user-queries?user_id={worker_b_id}", headers=headers_a)
    assert cross_filter.status_code == 200
    assert cross_filter.json() == []

    # Admin B sees only Tenant B
    client_b = TestClient(app)
    headers_b = login(client_b, "TB-ADMIN-0001", company_name="Tenant B")
    res_b = client_b.get("/api/admin/user-queries", headers=headers_b)
    assert res_b.status_code == 200
    assert [i["query"] for i in res_b.json()] == ["Tenant B confidential question"]

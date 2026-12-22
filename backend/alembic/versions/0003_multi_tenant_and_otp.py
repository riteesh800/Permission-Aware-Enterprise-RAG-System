"""add multi-tenant columns, tenants table, and email_otps table"""

import sqlalchemy as sa
from alembic import op

revision = "0003_multi_tenant_and_otp"
down_revision = "0002_pgvector"
branch_labels = None
depends_on = None


def _table_names(bind) -> set[str]:
    return set(sa.inspect(bind).get_table_names())


def _column_names(bind, table: str) -> set[str]:
    return {col["name"] for col in sa.inspect(bind).get_columns(table)}


def _add_tenant_column(bind, table: str) -> None:
    if table not in _table_names(bind):
        return
    if "tenant_id" not in _column_names(bind, table):
        op.add_column(table, sa.Column("tenant_id", sa.String(36), nullable=True))
    indexes = {idx["name"] for idx in sa.inspect(bind).get_indexes(table)}
    idx_name = f"ix_{table}_tenant_id"
    if idx_name not in indexes:
        op.create_index(idx_name, table, ["tenant_id"])


def _replace_global_unique_name(bind, table: str, uq_name: str) -> None:
    if bind.dialect.name != "postgresql" or table not in _table_names(bind):
        return
    inspector = sa.inspect(bind)
    for uq in inspector.get_unique_constraints(table):
        if uq.get("column_names") == ["name"] and uq.get("name"):
            op.drop_constraint(uq["name"], table, type_="unique")
    existing_names = {uq.get("name") for uq in inspector.get_unique_constraints(table)}
    if uq_name not in existing_names:
        op.create_unique_constraint(uq_name, table, ["tenant_id", "name"])


def upgrade() -> None:
    bind = op.get_bind()
    tables = _table_names(bind)

    if "tenants" not in tables:
        op.create_table(
            "tenants",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("name", sa.String(200), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        )

    if "email_otps" not in tables:
        op.create_table(
            "email_otps",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("email", sa.String(320), nullable=False),
            sa.Column("otp_hash", sa.String(64), nullable=False),
            sa.Column("purpose", sa.String(50), nullable=False, server_default="admin_registration"),
            sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("is_used", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        )
        op.create_index("ix_email_otps_email", "email_otps", ["email"])

    for table in ("departments", "roles", "groups", "users", "documents", "audit_logs"):
        _add_tenant_column(bind, table)

    _replace_global_unique_name(bind, "departments", "uq_dept_tenant_name")
    _replace_global_unique_name(bind, "roles", "uq_role_tenant_name")
    _replace_global_unique_name(bind, "groups", "uq_group_tenant_name")


def downgrade() -> None:
    bind = op.get_bind()
    tables = _table_names(bind)

    for table, uq_name in (
        ("departments", "uq_dept_tenant_name"),
        ("roles", "uq_role_tenant_name"),
        ("groups", "uq_group_tenant_name"),
    ):
        if bind.dialect.name == "postgresql" and table in tables:
            existing_names = {uq.get("name") for uq in sa.inspect(bind).get_unique_constraints(table)}
            if uq_name in existing_names:
                op.drop_constraint(uq_name, table, type_="unique")

    for table in ("audit_logs", "documents", "users", "groups", "roles", "departments"):
        if table in tables and "tenant_id" in _column_names(bind, table):
            indexes = {idx["name"] for idx in sa.inspect(bind).get_indexes(table)}
            idx_name = f"ix_{table}_tenant_id"
            if idx_name in indexes:
                op.drop_index(idx_name, table_name=table)
            op.drop_column(table, "tenant_id")

    if "email_otps" in tables:
        op.drop_table("email_otps")
    if "tenants" in tables:
        op.drop_table("tenants")

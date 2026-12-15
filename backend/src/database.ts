import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Pool } from "pg";
import { getSettings } from "./config.js";
import { toSqliteUtc } from "./utils/dates.js";

export type SqlParam = string | number | boolean | null | Date | Buffer | Uint8Array;

export interface DbRow {
  [key: string]: unknown;
}

function toPgSql(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

function normalizeParamForSqlite(p: SqlParam): SQLInputValue {
  if (p === undefined) return null;
  if (p instanceof Date) return toSqliteUtc(p);
  if (typeof p === "boolean") return p ? 1 : 0;
  if (Buffer.isBuffer(p)) return new Uint8Array(p);
  return p as SQLInputValue;
}

function normalizeParamForPg(p: SqlParam): unknown {
  if (p === undefined) return null;
  return p;
}

function resolveSqlitePath(databaseUrl: string): string {
  if (databaseUrl === "sqlite:///:memory:" || databaseUrl === "sqlite://:memory:") {
    return ":memory:";
  }
  let raw = databaseUrl.replace(/^sqlite:\/\/\//, "");
  if (!raw.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(raw)) {
    return path.resolve(process.cwd(), raw);
  }
  // Handle Windows paths like /C:/... or C:/...
  if (/^\/[A-Za-z]:\//.test(raw)) {
    raw = raw.slice(1);
  }
  return raw;
}

function normalizePgUrl(databaseUrl: string): string {
  return databaseUrl.replace(/^postgresql\+[^:]+:\/\//, "postgresql://");
}

export class DatabaseClient {
  private sqlite: DatabaseSync | null = null;
  private pgPool: Pool | null = null;
  private dialect: "sqlite" | "postgresql";
  private url: string;

  constructor(databaseUrl?: string) {
    this.url = databaseUrl ?? getSettings().databaseUrl;
    if (this.url.startsWith("sqlite:")) {
      this.dialect = "sqlite";
      const filePath = resolveSqlitePath(this.url);
      if (filePath !== ":memory:") {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
      }
      this.sqlite = new DatabaseSync(filePath);
      this.sqlite.exec("PRAGMA foreign_keys = ON;");
      this.sqlite.exec("PRAGMA journal_mode = WAL;");
    } else {
      this.dialect = "postgresql";
      this.pgPool = new Pool({ connectionString: normalizePgUrl(this.url) });
    }
  }

  public isPostgres(): boolean {
    return this.dialect === "postgresql";
  }

  public formatDateParam(date: Date = new Date()): Date | string {
    return this.isPostgres() ? date : toSqliteUtc(date);
  }

  public async queryAll<T extends DbRow = DbRow>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    if (this.sqlite) {
      const stmt = this.sqlite.prepare(sql);
      const norm = params.map(normalizeParamForSqlite);
      return stmt.all(...norm) as unknown as T[];
    }
    const res = await this.pgPool!.query(toPgSql(sql), params.map(normalizeParamForPg));
    return res.rows as T[];
  }

  public async queryOne<T extends DbRow = DbRow>(sql: string, params: SqlParam[] = []): Promise<T | null> {
    if (this.sqlite) {
      const stmt = this.sqlite.prepare(sql);
      const norm = params.map(normalizeParamForSqlite);
      const row = stmt.get(...norm);
      return (row as unknown as T) ?? null;
    }
    const res = await this.pgPool!.query(toPgSql(sql), params.map(normalizeParamForPg));
    return (res.rows[0] as T) ?? null;
  }

  public async execute(sql: string, params: SqlParam[] = []): Promise<{ changes: number }> {
    if (this.sqlite) {
      const stmt = this.sqlite.prepare(sql);
      const norm = params.map(normalizeParamForSqlite);
      const info = stmt.run(...norm);
      return { changes: Number(info.changes ?? 0) };
    }
    const res = await this.pgPool!.query(toPgSql(sql), params.map(normalizeParamForPg));
    return { changes: res.rowCount ?? 0 };
  }

  public async execRaw(sql: string): Promise<void> {
    if (this.sqlite) {
      this.sqlite.exec(sql);
      return;
    }
    await this.pgPool!.query(sql);
  }

  public async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.sqlite) {
      this.sqlite.exec("BEGIN");
      try {
        const result = await fn();
        this.sqlite.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          this.sqlite.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw err;
      }
    }
    // For pg Pool simple operations; serialize via single BEGIN/COMMIT if needed
    return fn();
  }

  public async close(): Promise<void> {
    if (this.sqlite) {
      this.sqlite.close();
      this.sqlite = null;
    }
    if (this.pgPool) {
      await this.pgPool.end();
      this.pgPool = null;
    }
  }
}

let dbInstance: DatabaseClient | null = null;

export function getDb(): DatabaseClient {
  if (!dbInstance) {
    dbInstance = new DatabaseClient(getSettings().databaseUrl);
  }
  return dbInstance;
}

export async function resetDb(): Promise<DatabaseClient> {
  if (dbInstance) {
    await dbInstance.close();
    dbInstance = null;
  }
  dbInstance = new DatabaseClient(getSettings().databaseUrl);
  return dbInstance;
}

export async function initDb(db: DatabaseClient = getDb()): Promise<void> {
  const isPg = db.isPostgres();
  const dtType = isPg ? "TIMESTAMPTZ" : "DATETIME";
  const dtDefault = isPg ? "NOW()" : "(CURRENT_TIMESTAMP)";
  const boolTrue = isPg ? "TRUE" : "1";
  const boolFalse = isPg ? "FALSE" : "0";

  const statements = [
    `CREATE TABLE IF NOT EXISTS tenants (
      id VARCHAR(36) PRIMARY KEY,
      name VARCHAR(200) NOT NULL,
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault}
    )`,
    `CREATE TABLE IF NOT EXISTS departments (
      id VARCHAR(36) PRIMARY KEY,
      tenant_id VARCHAR(36),
      name VARCHAR(120) NOT NULL,
      description TEXT,
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault},
      CONSTRAINT uq_dept_tenant_name UNIQUE (tenant_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS roles (
      id VARCHAR(36) PRIMARY KEY,
      tenant_id VARCHAR(36),
      name VARCHAR(120) NOT NULL,
      description TEXT,
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault},
      CONSTRAINT uq_role_tenant_name UNIQUE (tenant_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS groups (
      id VARCHAR(36) PRIMARY KEY,
      tenant_id VARCHAR(36),
      name VARCHAR(120) NOT NULL,
      description TEXT,
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault},
      CONSTRAINT uq_group_tenant_name UNIQUE (tenant_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(36) PRIMARY KEY,
      unique_identifier VARCHAR(32) NOT NULL UNIQUE,
      email VARCHAR(320) NOT NULL UNIQUE,
      full_name VARCHAR(200) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      app_role VARCHAR(20) NOT NULL DEFAULT 'EMPLOYEE',
      tenant_id VARCHAR(36),
      department_id VARCHAR(36) REFERENCES departments(id),
      is_active BOOLEAN NOT NULL DEFAULT ${boolTrue},
      must_change_password BOOLEAN NOT NULL DEFAULT ${boolTrue},
      permission_version INTEGER NOT NULL DEFAULT 1,
      failed_login_count INTEGER NOT NULL DEFAULT 0,
      locked_until ${dtType},
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault},
      updated_at ${dtType} NOT NULL DEFAULT ${dtDefault},
      last_login_at ${dtType}
    )`,
    `CREATE TABLE IF NOT EXISTS user_roles (
      user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role_id VARCHAR(36) NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id, role_id),
      CONSTRAINT uq_user_role UNIQUE (user_id, role_id)
    )`,
    `CREATE TABLE IF NOT EXISTS user_groups (
      user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      group_id VARCHAR(36) NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id, group_id),
      CONSTRAINT uq_user_group UNIQUE (user_id, group_id)
    )`,
    `CREATE TABLE IF NOT EXISTS refresh_tokens (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash VARCHAR(128) NOT NULL UNIQUE,
      expires_at ${dtType} NOT NULL,
      revoked BOOLEAN NOT NULL DEFAULT ${boolFalse},
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault}
    )`,
    `CREATE TABLE IF NOT EXISTS documents (
      id VARCHAR(36) PRIMARY KEY,
      external_id VARCHAR(64) NOT NULL UNIQUE,
      filename VARCHAR(255) NOT NULL,
      title VARCHAR(255) NOT NULL,
      document_type VARCHAR(32) NOT NULL,
      tenant_id VARCHAR(36),
      owner_user_id VARCHAR(36) REFERENCES users(id),
      department_id VARCHAR(36) REFERENCES departments(id),
      classification VARCHAR(32) NOT NULL DEFAULT 'UNCLASSIFIED',
      storage_path VARCHAR(500) NOT NULL,
      checksum VARCHAR(64) NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      permission_version INTEGER NOT NULL DEFAULT 1,
      ingestion_status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      ingestion_error TEXT,
      is_searchable BOOLEAN NOT NULL DEFAULT ${boolFalse},
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault},
      updated_at ${dtType} NOT NULL DEFAULT ${dtDefault}
    )`,
    `CREATE TABLE IF NOT EXISTS document_acl (
      id VARCHAR(36) PRIMARY KEY,
      document_id VARCHAR(36) NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      principal_type VARCHAR(20) NOT NULL,
      principal_id VARCHAR(36),
      permission VARCHAR(20) NOT NULL DEFAULT 'READ',
      department_scoped BOOLEAN NOT NULL DEFAULT ${boolFalse},
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault},
      CONSTRAINT uq_document_acl UNIQUE (document_id, principal_type, principal_id, permission)
    )`,
    `CREATE TABLE IF NOT EXISTS document_chunks (
      id VARCHAR(36) PRIMARY KEY,
      document_id VARCHAR(36) NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      section_title VARCHAR(255),
      page_number INTEGER,
      source_location VARCHAR(255),
      embedding_json TEXT,
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault}
    )`,
    `CREATE TABLE IF NOT EXISTS conversations (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(200) NOT NULL DEFAULT 'Conversation',
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault},
      updated_at ${dtType} NOT NULL DEFAULT ${dtDefault}
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id VARCHAR(36) PRIMARY KEY,
      conversation_id VARCHAR(36) NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role VARCHAR(20) NOT NULL,
      content TEXT NOT NULL,
      citations_json TEXT,
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault}
    )`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(36) PRIMARY KEY,
      timestamp ${dtType} NOT NULL DEFAULT ${dtDefault},
      tenant_id VARCHAR(36),
      actor_user_id VARCHAR(36),
      action VARCHAR(80) NOT NULL,
      request_id VARCHAR(64) NOT NULL,
      query_hash VARCHAR(64),
      document_id VARCHAR(36),
      result_count INTEGER,
      denied_result_count INTEGER,
      status VARCHAR(20) NOT NULL,
      ip_hash VARCHAR(64),
      detail TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS email_otps (
      id VARCHAR(36) PRIMARY KEY,
      email VARCHAR(320) NOT NULL,
      otp_hash VARCHAR(64) NOT NULL,
      purpose VARCHAR(50) NOT NULL DEFAULT 'admin_registration',
      attempts INTEGER NOT NULL DEFAULT 0,
      is_used BOOLEAN NOT NULL DEFAULT ${boolFalse},
      expires_at ${dtType} NOT NULL,
      created_at ${dtType} NOT NULL DEFAULT ${dtDefault}
    )`,
    `CREATE INDEX IF NOT EXISTS ix_departments_tenant_id ON departments(tenant_id)`,
    `CREATE INDEX IF NOT EXISTS ix_roles_tenant_id ON roles(tenant_id)`,
    `CREATE INDEX IF NOT EXISTS ix_groups_tenant_id ON groups(tenant_id)`,
    `CREATE INDEX IF NOT EXISTS ix_users_app_role ON users(app_role)`,
    `CREATE INDEX IF NOT EXISTS ix_users_tenant_id ON users(tenant_id)`,
    `CREATE INDEX IF NOT EXISTS ix_refresh_tokens_user_id ON refresh_tokens(user_id)`,
    `CREATE INDEX IF NOT EXISTS ix_documents_tenant_id ON documents(tenant_id)`,
    `CREATE INDEX IF NOT EXISTS ix_document_acl_document_id ON document_acl(document_id)`,
    `CREATE INDEX IF NOT EXISTS ix_document_chunks_document_id ON document_chunks(document_id)`,
    `CREATE INDEX IF NOT EXISTS ix_conversations_user_id ON conversations(user_id)`,
    `CREATE INDEX IF NOT EXISTS ix_messages_conversation_id ON messages(conversation_id)`,
    `CREATE INDEX IF NOT EXISTS ix_audit_logs_timestamp ON audit_logs(timestamp)`,
    `CREATE INDEX IF NOT EXISTS ix_audit_logs_tenant_id ON audit_logs(tenant_id)`,
    `CREATE INDEX IF NOT EXISTS ix_audit_logs_actor_user_id ON audit_logs(actor_user_id)`,
    `CREATE INDEX IF NOT EXISTS ix_audit_logs_action ON audit_logs(action)`,
    `CREATE INDEX IF NOT EXISTS ix_audit_logs_request_id ON audit_logs(request_id)`,
    `CREATE INDEX IF NOT EXISTS ix_email_otps_email ON email_otps(email)`,
  ];

  for (const stmt of statements) {
    await db.execRaw(stmt);
  }
}

export async function ensurePgvector(db: DatabaseClient = getDb()): Promise<void> {
  if (!db.isPostgres()) return;
  const dim = Number(getSettings().embeddingDim);
  await db.execRaw("CREATE EXTENSION IF NOT EXISTS vector");
  await db.execRaw(`ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS embedding vector(${dim})`);
}

export async function dropAllTables(db: DatabaseClient = getDb()): Promise<void> {
  const tables = [
    "email_otps",
    "audit_logs",
    "messages",
    "conversations",
    "document_chunks",
    "document_acl",
    "documents",
    "refresh_tokens",
    "user_groups",
    "user_roles",
    "users",
    "groups",
    "roles",
    "departments",
    "tenants",
  ];
  for (const t of tables) {
    await db.execRaw(`DROP TABLE IF EXISTS ${t}${db.isPostgres() ? " CASCADE" : ""}`);
  }
}

import crypto from "node:crypto";
import type { DatabaseClient } from "../database.js";
import { hashIp, hashQuery } from "../security/crypto.js";

export interface AuditRecordInput {
  actorUserId: string | null;
  action: string;
  requestId: string;
  status: string;
  query?: string | null;
  documentId?: string | null;
  resultCount?: number | null;
  deniedResultCount?: number | null;
  ip?: string | null;
  detail?: string | null;
  secret?: string;
  tenantId?: string | null;
}

export class AuditService {
  constructor(private readonly db: DatabaseClient) {}

  async record(input: AuditRecordInput): Promise<{ id: string }> {
    const id = crypto.randomUUID();
    const now = this.db.formatDateParam(new Date());
    const queryHash = input.query ? hashQuery(input.query) : null;
    const ipHash = input.ip ? hashIp(input.ip, input.secret ?? "audit") : null;

    await this.db.execute(
      `INSERT INTO audit_logs (
        id, timestamp, tenant_id, actor_user_id, action, request_id,
        query_hash, document_id, result_count, denied_result_count,
        status, ip_hash, detail
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        now,
        input.tenantId ?? null,
        input.actorUserId ?? null,
        input.action,
        input.requestId,
        queryHash,
        input.documentId ?? null,
        input.resultCount ?? null,
        input.deniedResultCount ?? null,
        input.status,
        ipHash,
        input.detail ?? null,
      ],
    );

    return { id };
  }
}

import type { FastifyInstance } from "fastify";
import type { DatabaseClient } from "../database.js";
import { getAdminUserReadonly } from "../deps.js";
import { formatIsoUtc } from "../utils/dates.js";

export function registerAdminAuditRoutes(app: FastifyInstance, db: DatabaseClient): void {
  app.get("/api/admin/audit-logs", async (request) => {
    const admin = await getAdminUserReadonly(db, request);
    const adminTenant = admin.tenant_id || admin.id;

    const rows = await db.queryAll<{
      id: string;
      timestamp: string | Date;
      actor_user_id: string | null;
      actor_full_name: string | null;
      action: string;
      status: string;
      request_id: string;
      document_id: string | null;
      result_count: number | null;
      denied_result_count: number | null;
      detail: string | null;
    }>(
      `SELECT a.id, a.timestamp, a.actor_user_id, u.full_name as actor_full_name,
              a.action, a.status, a.request_id, a.document_id,
              a.result_count, a.denied_result_count, a.detail
       FROM audit_logs a
       LEFT JOIN users u ON a.actor_user_id = u.id
       WHERE a.tenant_id = ?
       ORDER BY a.timestamp DESC
       LIMIT 200`,
      [adminTenant],
    );

    return rows.map((row) => {
      let reqId = row.request_id;
      if (reqId === "employee" && row.actor_full_name) {
        reqId = row.actor_full_name;
      }
      return {
        id: row.id,
        timestamp: formatIsoUtc(row.timestamp),
        actor_user_id: row.actor_user_id,
        actor_name: row.actor_full_name ?? row.actor_user_id,
        action: row.action,
        status: row.status,
        request_id: reqId,
        document_id: row.document_id,
        result_count: row.result_count,
        denied_result_count: row.denied_result_count,
        target: row.detail,
      };
    });
  });
}

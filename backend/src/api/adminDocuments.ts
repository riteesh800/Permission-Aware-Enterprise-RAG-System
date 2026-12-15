import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { AuditService } from "../audit/service.js";
import type { DocumentAclRow, DocumentRow } from "../authorization/service.js";
import { getSettings } from "../config.js";
import type { DatabaseClient } from "../database.js";
import { getAdminUser, getAdminUserReadonly } from "../deps.js";
import { HttpError } from "../errors.js";
import { type AclInput, IngestionService } from "../ingestion/service.js";
import { IngestionStatus } from "../models/enums.js";
import { PatchDocumentRequestSchema } from "../schemas.js";
import { toBool } from "../utils/dates.js";

function docOut(doc: DocumentRow, acls: DocumentAclRow[]) {
  return {
    id: doc.id,
    external_id: doc.external_id,
    filename: doc.filename,
    title: doc.title,
    document_type: doc.document_type,
    owner_user_id: doc.owner_user_id,
    department_id: doc.department_id,
    checksum: doc.checksum,
    version: Number(doc.version),
    ingestion_status: doc.ingestion_status,
    ingestion_error: doc.ingestion_error,
    is_searchable: toBool(doc.is_searchable),
    acls: acls.map((a) => ({
      id: a.id,
      principal_type: a.principal_type,
      principal_id: a.principal_id,
      permission: a.permission,
      department_scoped: toBool(a.department_scoped),
    })),
  };
}

async function loadDocAcls(db: DatabaseClient, docId: string): Promise<DocumentAclRow[]> {
  return db.queryAll<DocumentAclRow>("SELECT * FROM document_acl WHERE document_id = ?", [docId]);
}

export function registerAdminDocumentsRoutes(app: FastifyInstance, db: DatabaseClient): void {
  app.post("/api/admin/documents", async (request) => {
    const admin = await getAdminUser(db, request);
    let fileBuffer: Buffer | null = null;
    let filename = "upload.bin";
    let contentType: string | null = null;
    const fields: Record<string, string> = {};

    const parts = request.parts();
    for await (const part of parts) {
      if (part.type === "file") {
        fileBuffer = await part.toBuffer();
        filename = part.filename || "upload.bin";
        contentType = part.mimetype || null;
      } else {
        fields[part.fieldname] = String(part.value ?? "");
      }
    }

    if (!fileBuffer || !fields.title) {
      throw new HttpError(400, "Unable to process request");
    }

    const title = fields.title;
    const documentType = fields.document_type || "file";
    const ownerUserId = fields.owner_user_id || null;
    const departmentId = fields.department_id || null;
    const aclsJson = fields.acls_json ?? "[]";

    let acls: AclInput[];
    try {
      const parsed = JSON.parse(aclsJson);
      if (!Array.isArray(parsed)) {
        throw new Error("acls");
      }
      acls = parsed as AclInput[];
    } catch {
      throw new HttpError(400, "Invalid ACL payload");
    }

    const adminTenant = admin.tenant_id || admin.id;
    let document: DocumentRow;
    try {
      document = await new IngestionService(db).storeAndIngest({
        filename,
        contentType,
        data: fileBuffer,
        title,
        documentType,
        ownerUserId,
        departmentId,
        acls,
        tenantId: adminTenant,
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(
        400,
        `Unable to process request: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const docAcls = await loadDocAcls(db, document.id);
    const reqId = (request.headers["x-request-id"] as string | undefined) || "admin";
    await new AuditService(db).record({
      actorUserId: admin.id,
      tenantId: adminTenant,
      action: "upload_document",
      requestId: reqId,
      status: "SUCCESS",
      documentId: document.id,
      secret: getSettings().sessionSecret,
    });

    return docOut(document, docAcls);
  });

  app.get("/api/admin/documents", async (request) => {
    const admin = await getAdminUserReadonly(db, request);
    const adminTenant = admin.tenant_id || admin.id;
    const docs = await db.queryAll<DocumentRow>(
      "SELECT * FROM documents WHERE tenant_id = ? ORDER BY created_at DESC",
      [adminTenant],
    );
    if (docs.length === 0) return [];
    const ids = docs.map((d) => d.id);
    const placeholders = ids.map(() => "?").join(", ");
    const allAcls = await db.queryAll<DocumentAclRow>(
      `SELECT * FROM document_acl WHERE document_id IN (${placeholders})`,
      ids,
    );
    const byDoc = new Map<string, DocumentAclRow[]>();
    for (const acl of allAcls) {
      let arr = byDoc.get(acl.document_id);
      if (!arr) {
        arr = [];
        byDoc.set(acl.document_id, arr);
      }
      arr.push(acl);
    }
    return docs.map((d) => docOut(d, byDoc.get(d.id) ?? []));
  });

  app.get<{ Params: { document_id: string } }>(
    "/api/admin/documents/:document_id",
    async (request) => {
      const admin = await getAdminUserReadonly(db, request);
      const adminTenant = admin.tenant_id || admin.id;
      const doc = await db.queryOne<DocumentRow>(
        "SELECT * FROM documents WHERE id = ? AND tenant_id = ?",
        [request.params.document_id, adminTenant],
      );
      if (!doc) {
        throw new HttpError(404, "Not found");
      }
      const acls = await loadDocAcls(db, doc.id);
      return docOut(doc, acls);
    },
  );

  app.patch<{ Params: { document_id: string } }>(
    "/api/admin/documents/:document_id",
    async (request) => {
      const admin = await getAdminUser(db, request);
      const payload = PatchDocumentRequestSchema.parse(request.body);
      const adminTenant = admin.tenant_id || admin.id;

      const doc = await db.queryOne<DocumentRow>(
        "SELECT * FROM documents WHERE id = ? AND tenant_id = ?",
        [request.params.document_id, adminTenant],
      );
      if (!doc) {
        throw new HttpError(404, "Not found");
      }

      let title = doc.title;
      let departmentId = doc.department_id;
      let ownerUserId = doc.owner_user_id;
      let status = doc.ingestion_status;
      let isSearchable = toBool(doc.is_searchable);
      let permVersion = Number(doc.permission_version);

      if (payload.title !== undefined && payload.title !== null) {
        title = payload.title;
      }
      if ("department_id" in payload) {
        departmentId = payload.department_id ?? null;
      }
      if ("owner_user_id" in payload) {
        ownerUserId = payload.owner_user_id ?? null;
      }
      if (payload.disabled === true) {
        status = IngestionStatus.DISABLED;
        isSearchable = false;
      }
      if (payload.disabled === false && status === IngestionStatus.DISABLED) {
        status = IngestionStatus.COMPLETED;
        isSearchable = true;
      }

      const now = db.formatDateParam(new Date());
      if (payload.acls !== undefined && payload.acls !== null) {
        await db.execute("DELETE FROM document_acl WHERE document_id = ?", [doc.id]);
        for (const entry of payload.acls) {
          await db.execute(
            `INSERT INTO document_acl (
              id, document_id, principal_type, principal_id, permission, department_scoped, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              crypto.randomUUID(),
              doc.id,
              entry.principal_type,
              entry.principal_id ?? null,
              entry.permission ?? "READ",
              Boolean(entry.department_scoped ?? false),
              now,
            ],
          );
        }
        permVersion += 1;
      }

      await db.execute(
        `UPDATE documents
         SET title = ?, department_id = ?, owner_user_id = ?, ingestion_status = ?,
             is_searchable = ?, permission_version = ?, updated_at = ?
         WHERE id = ?`,
        [title, departmentId, ownerUserId, status, isSearchable, permVersion, now, doc.id],
      );

      const updated = await db.queryOne<DocumentRow>("SELECT * FROM documents WHERE id = ?", [
        doc.id,
      ]);
      const acls = await loadDocAcls(db, doc.id);

      const reqId = (request.headers["x-request-id"] as string | undefined) || "admin";
      await new AuditService(db).record({
        actorUserId: admin.id,
        tenantId: adminTenant,
        action: "patch_document",
        requestId: reqId,
        status: "SUCCESS",
        documentId: doc.id,
        secret: getSettings().sessionSecret,
      });

      return docOut(updated ?? doc, acls);
    },
  );

  app.delete<{ Params: { document_id: string } }>(
    "/api/admin/documents/:document_id",
    async (request) => {
      const admin = await getAdminUser(db, request);
      const adminTenant = admin.tenant_id || admin.id;
      const doc = await db.queryOne<DocumentRow>("SELECT * FROM documents WHERE id = ?", [
        request.params.document_id,
      ]);
      if (!doc || doc.tenant_id !== adminTenant) {
        throw new HttpError(404, "Not found");
      }
      await new IngestionService(db).deleteDocument(doc);

      const reqId = (request.headers["x-request-id"] as string | undefined) || "admin";
      await new AuditService(db).record({
        actorUserId: admin.id,
        tenantId: adminTenant,
        action: "delete_document",
        requestId: reqId,
        status: "SUCCESS",
        documentId: doc.id,
        secret: getSettings().sessionSecret,
      });

      return { ok: true };
    },
  );

  app.post<{ Params: { document_id: string } }>(
    "/api/admin/documents/:document_id/reindex",
    async (request) => {
      const admin = await getAdminUser(db, request);
      const adminTenant = admin.tenant_id || admin.id;
      const doc = await db.queryOne<DocumentRow>("SELECT * FROM documents WHERE id = ?", [
        request.params.document_id,
      ]);
      if (!doc || doc.tenant_id !== adminTenant) {
        throw new HttpError(404, "Not found");
      }

      try {
        await new IngestionService(db).reindex(doc);
      } catch {
        throw new HttpError(400, "Unable to process request");
      }

      const updated = await db.queryOne<DocumentRow>("SELECT * FROM documents WHERE id = ?", [
        doc.id,
      ]);
      const acls = await loadDocAcls(db, doc.id);

      const reqId = (request.headers["x-request-id"] as string | undefined) || "admin";
      await new AuditService(db).record({
        actorUserId: admin.id,
        tenantId: adminTenant,
        action: "reindex_document",
        requestId: reqId,
        status: "SUCCESS",
        documentId: doc.id,
        secret: getSettings().sessionSecret,
      });

      return docOut(updated ?? doc, acls);
    },
  );
}

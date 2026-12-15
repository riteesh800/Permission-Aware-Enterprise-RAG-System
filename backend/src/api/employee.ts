import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { AuditService } from "../audit/service.js";
import { AuthorizationService, type DocumentRow } from "../authorization/service.js";
import { getSettings } from "../config.js";
import type { DatabaseClient } from "../database.js";
import { getCurrentUser } from "../deps.js";
import { HttpError } from "../errors.js";
import { formatIsoUtc } from "../utils/dates.js";

function docOut(doc: DocumentRow) {
  return {
    id: doc.id,
    filename: doc.filename,
    title: doc.title,
    document_type: doc.document_type,
    created_at: formatIsoUtc(doc.created_at),
  };
}

export function registerEmployeeRoutes(app: FastifyInstance, db: DatabaseClient): void {
  app.get("/api/employee/documents", async (request) => {
    const user = await getCurrentUser(db, request);
    const authService = new AuthorizationService(db);
    const allowedDocIds = await authService.allowedDocumentIdsSubquery(user);
    if (allowedDocIds.length === 0) return [];

    const placeholders = allowedDocIds.map(() => "?").join(", ");
    const docs = await db.queryAll<DocumentRow>(
      `SELECT * FROM documents WHERE id IN (${placeholders}) ORDER BY created_at DESC`,
      allowedDocIds,
    );
    return docs.map(docOut);
  });

  app.get<{ Params: { document_id: string } }>(
    "/api/employee/documents/:document_id/download",
    async (request, reply) => {
      const user = await getCurrentUser(db, request);
      const authService = new AuthorizationService(db);

      const doc = await db.queryOne<DocumentRow>("SELECT * FROM documents WHERE id = ?", [
        request.params.document_id,
      ]);
      if (!doc) {
        throw new HttpError(404, "Document not found");
      }

      const decision = await authService.decide(authService.contextFor(user), doc);
      if (!decision.allowed) {
        throw new HttpError(403, "Access denied");
      }

      const settings = getSettings();
      const storageRoot = path.resolve(settings.storagePath);
      const fullPath = path.resolve(storageRoot, doc.storage_path);

      // Prevent path traversal — resolved path must stay inside storage root
      if (
        fullPath !== storageRoot &&
        !fullPath.startsWith(storageRoot + path.sep)
      ) {
        throw new HttpError(403, "Access denied");
      }

      if (!fs.existsSync(fullPath)) {
        throw new HttpError(404, "Document file missing from storage");
      }

      const reqId = (request.headers["x-request-id"] as string | undefined) || "employee";
      await new AuditService(db).record({
        actorUserId: user.id,
        tenantId: user.tenant_id,
        action: "download_document",
        requestId: reqId,
        status: "SUCCESS",
        documentId: doc.id,
        secret: settings.sessionSecret,
      });

      const stream = fs.createReadStream(fullPath);
      const safeName = doc.filename.replace(/["\r\n]/g, "_");
      return reply
        .header("Content-Type", "application/octet-stream")
        .header("Content-Disposition", `attachment; filename="${safeName}"`)
        .send(stream);
    },
  );
}

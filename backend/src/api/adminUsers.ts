import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { AuditService } from "../audit/service.js";
import { AuthenticationService, type UserRow } from "../auth/service.js";
import type { DocumentRow } from "../authorization/service.js";
import { getSettings } from "../config.js";
import type { DatabaseClient } from "../database.js";
import { getAdminUser, getAdminUserReadonly } from "../deps.js";
import { HttpError } from "../errors.js";
import { IngestionService } from "../ingestion/service.js";
import { AppRole, IngestionStatus } from "../models/enums.js";
import {
  CreateDepartmentRequestSchema,
  CreateUserRequestSchema,
  DeleteUserRequestSchema,
  PatchUserRequestSchema,
  ResetPasswordRequestSchema,
  VerifyDeleteRequestSchema,
} from "../schemas.js";
import {
  createDeleteVerificationToken,
  decodeToken,
  hashToken,
  verifyPassword,
} from "../security/crypto.js";
import { UserService } from "../users/service.js";
import { formatIsoUtc, parseDbDate, toBool } from "../utils/dates.js";
import { toUserPublic } from "./auth.js";

async function publicUser(user: UserRow, db: DatabaseClient) {
  const auth = await new AuthenticationService(db).toAuthUser(user);
  return toUserPublic(auth);
}

export function registerAdminUsersRoutes(app: FastifyInstance, db: DatabaseClient): void {
  app.get("/api/admin/dashboard", async (request) => {
    const admin = await getAdminUserReadonly(db, request);
    const adminTenant = admin.tenant_id || admin.id;

    const users = await db.queryAll<UserRow>("SELECT * FROM users WHERE tenant_id = ?", [
      adminTenant,
    ]);
    const docs = await db.queryAll<DocumentRow>("SELECT * FROM documents WHERE tenant_id = ?", [
      adminTenant,
    ]);
    const failed = docs.filter((d) => d.ingestion_status === IngestionStatus.FAILED);

    const events = await db.queryAll<{
      id: string;
      timestamp: string | Date;
      action: string;
      full_name: string;
    }>(
      `SELECT a.id, a.timestamp, a.action, u.full_name
       FROM audit_logs a
       JOIN users u ON a.actor_user_id = u.id
       WHERE a.tenant_id = ?
         AND a.action = 'change_password'
         AND u.app_role = ?
       ORDER BY a.timestamp DESC
       LIMIT 10`,
      [adminTenant, AppRole.EMPLOYEE],
    );

    const eventsData = events.map((ev) => ({
      id: ev.id,
      timestamp: formatIsoUtc(ev.timestamp),
      action: ev.action,
      name: ev.full_name,
    }));

    return {
      total_users: users.length,
      active_users: users.filter((u) => toBool(u.is_active)).length,
      documents: docs.length,
      failed_ingestions: failed.length,
      recent_security_events: eventsData,
    };
  });

  app.get("/api/admin/org", async (request) => {
    const admin = await getAdminUserReadonly(db, request);
    const adminTenant = admin.tenant_id || admin.id;
    const departments = await db.queryAll<{ id: string; name: string; description: string | null }>(
      "SELECT id, name, description FROM departments WHERE tenant_id = ?",
      [adminTenant],
    );
    const roles = await db.queryAll<{ id: string; name: string; description: string | null }>(
      "SELECT id, name, description FROM roles WHERE tenant_id = ?",
      [adminTenant],
    );
    const groups = await db.queryAll<{ id: string; name: string; description: string | null }>(
      "SELECT id, name, description FROM groups WHERE tenant_id = ?",
      [adminTenant],
    );
    return { departments, roles, groups };
  });

  app.post("/api/admin/org/departments", async (request) => {
    const admin = await getAdminUser(db, request);
    const payload = CreateDepartmentRequestSchema.parse(request.body);
    const adminTenant = admin.tenant_id || admin.id;
    const id = crypto.randomUUID();
    const now = db.formatDateParam(new Date());

    await db.execute(
      "INSERT INTO departments (id, tenant_id, name, description, created_at) VALUES (?, ?, ?, ?, ?)",
      [id, adminTenant, payload.name, payload.description ?? null, now],
    );
    return { id, name: payload.name, description: payload.description ?? null };
  });

  app.post("/api/admin/users", async (request) => {
    const admin = await getAdminUser(db, request);
    const payload = CreateUserRequestSchema.parse(request.body);
    const adminTenant = admin.tenant_id || admin.id;

    const user = await new UserService(db).createUser({
      email: payload.email,
      fullName: payload.full_name,
      password: payload.password,
      departmentId: payload.department_id ?? null,
      appRole: payload.app_role,
      uniqueIdentifier: payload.unique_identifier ?? null,
      mustChangePassword: payload.must_change_password,
      tenantId: adminTenant,
    });

    const reqId = (request.headers["x-request-id"] as string | undefined) || "admin";
    await new AuditService(db).record({
      actorUserId: admin.id,
      tenantId: adminTenant,
      action: "create_user",
      requestId: reqId,
      status: "SUCCESS",
      secret: getSettings().sessionSecret,
      detail: user.full_name,
    });

    return publicUser(user, db);
  });

  app.get("/api/admin/users", async (request) => {
    const admin = await getAdminUserReadonly(db, request);
    const adminTenant = admin.tenant_id || admin.id;
    const users = await db.queryAll<UserRow>(
      "SELECT * FROM users WHERE tenant_id = ? ORDER BY created_at DESC",
      [adminTenant],
    );
    return Promise.all(users.map((u) => publicUser(u, db)));
  });

  app.get<{ Params: { user_id: string } }>("/api/admin/users/:user_id", async (request) => {
    const admin = await getAdminUserReadonly(db, request);
    const adminTenant = admin.tenant_id || admin.id;
    const user = await db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [
      request.params.user_id,
    ]);
    if (!user || user.tenant_id !== adminTenant) {
      throw new HttpError(404, "Not found");
    }
    const data = await publicUser(user, db);
    const accessSummary = await new UserService(db).accessSummary(user);
    return { ...data, access_summary: accessSummary };
  });

  app.patch<{ Params: { user_id: string } }>("/api/admin/users/:user_id", async (request) => {
    const admin = await getAdminUser(db, request);
    const payload = PatchUserRequestSchema.parse(request.body);
    const adminTenant = admin.tenant_id || admin.id;

    const user = await db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [
      request.params.user_id,
    ]);
    if (!user || user.tenant_id !== adminTenant) {
      throw new HttpError(404, "Not found");
    }
    const updated = await new UserService(db).patchUser(user, payload);

    const reqId = (request.headers["x-request-id"] as string | undefined) || "admin";
    await new AuditService(db).record({
      actorUserId: admin.id,
      tenantId: adminTenant,
      action: "patch_user",
      requestId: reqId,
      status: "SUCCESS",
      secret: getSettings().sessionSecret,
      detail: updated.full_name,
    });

    return publicUser(updated, db);
  });

  app.post<{ Params: { user_id: string } }>(
    "/api/admin/users/:user_id/reset-password",
    async (request) => {
      const admin = await getAdminUser(db, request);
      const payload = ResetPasswordRequestSchema.parse(request.body);
      const adminTenant = admin.tenant_id || admin.id;

      const user = await db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [
        request.params.user_id,
      ]);
      if (!user || user.tenant_id !== adminTenant) {
        throw new HttpError(404, "Not found");
      }

      await new AuthenticationService(db).resetPassword(
        user,
        payload.password,
        payload.must_change_password,
      );

      const reqId = (request.headers["x-request-id"] as string | undefined) || "admin";
      await new AuditService(db).record({
        actorUserId: admin.id,
        tenantId: adminTenant,
        action: "reset_password",
        requestId: reqId,
        status: "SUCCESS",
        secret: getSettings().sessionSecret,
        detail: user.full_name,
      });

      return { ok: true };
    },
  );

  app.post<{ Params: { user_id: string } }>(
    "/api/admin/users/:user_id/verify-delete",
    async (request) => {
      const admin = await getAdminUser(db, request);
      const payload = VerifyDeleteRequestSchema.parse(request.body);
      if (request.params.user_id !== admin.id) {
        throw new HttpError(403, "Forbidden");
      }
      if (!payload.password && !payload.otp) {
        throw new HttpError(400, "Must provide password or otp");
      }

      if (payload.password) {
        const user = await db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [admin.id]);
        if (!user || !(await verifyPassword(payload.password, user.password_hash))) {
          throw new HttpError(400, "Invalid password");
        }
      } else if (payload.otp) {
        const email = admin.email.toLowerCase().trim();
        const otpRecord = await db.queryOne<{
          id: string;
          otp_hash: string;
          attempts: number;
          expires_at: string | Date;
        }>(
          `SELECT id, otp_hash, attempts, expires_at FROM email_otps
           WHERE email = ? AND purpose = 'account_deletion' AND is_used = ?
           ORDER BY created_at DESC LIMIT 1`,
          [email, false],
        );
        if (!otpRecord) {
          throw new HttpError(400, "No verification code was requested");
        }
        const exp = parseDbDate(otpRecord.expires_at);
        if (!exp || exp < new Date()) {
          throw new HttpError(400, "Verification code expired");
        }
        if (Number(otpRecord.attempts) >= 5) {
          await db.execute("UPDATE email_otps SET is_used = ? WHERE id = ?", [true, otpRecord.id]);
          throw new HttpError(400, "Too many invalid attempts");
        }
        if (otpRecord.otp_hash !== hashToken(payload.otp.trim())) {
          await db.execute("UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?", [
            otpRecord.id,
          ]);
          throw new HttpError(400, "Invalid verification code");
        }
        await db.execute("UPDATE email_otps SET is_used = ? WHERE id = ?", [true, otpRecord.id]);
      }

      const token = createDeleteVerificationToken(getSettings(), admin.id);
      return { ok: true, token };
    },
  );

  app.delete<{ Params: { user_id: string } }>("/api/admin/users/:user_id", async (request) => {
    const admin = await getAdminUser(db, request);
    const payload = DeleteUserRequestSchema.parse(request.body ?? null);
    const adminTenant = admin.tenant_id || admin.id;
    const userId = request.params.user_id;

    const user = await db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [userId]);
    if (!user || user.tenant_id !== adminTenant) {
      throw new HttpError(404, "Not found");
    }

    if (userId === admin.id) {
      if (!payload || !payload.token) {
        throw new HttpError(400, "Missing deletion verification token");
      }
      const settings = getSettings();
      const decoded = decodeToken(settings, payload.token);
      if (!decoded || decoded.type !== "delete_verification" || decoded.sub !== admin.id) {
        throw new HttpError(400, "Invalid or expired verification token");
      }

      const docs = await db.queryAll<DocumentRow>("SELECT * FROM documents WHERE tenant_id = ?", [
        adminTenant,
      ]);
      const ingestionSvc = new IngestionService(db, settings);
      for (const doc of docs) {
        await ingestionSvc.deleteDocument(doc);
      }

      await db.execute("DELETE FROM audit_logs WHERE tenant_id = ?", [adminTenant]);
      await db.execute("DELETE FROM users WHERE tenant_id = ?", [adminTenant]);
      await db.execute("DELETE FROM departments WHERE tenant_id = ?", [adminTenant]);
      await db.execute("DELETE FROM roles WHERE tenant_id = ?", [adminTenant]);
      await db.execute("DELETE FROM groups WHERE tenant_id = ?", [adminTenant]);
      await db.execute("DELETE FROM tenants WHERE id = ?", [adminTenant]);
    } else {
      await db.execute("UPDATE documents SET owner_user_id = NULL WHERE owner_user_id = ?", [
        userId,
      ]);
      await db.execute("DELETE FROM users WHERE id = ?", [userId]);

      const reqId = (request.headers["x-request-id"] as string | undefined) || "admin";
      await new AuditService(db).record({
        actorUserId: admin.id,
        tenantId: adminTenant,
        action: "delete_user",
        requestId: reqId,
        status: "SUCCESS",
        secret: getSettings().sessionSecret,
        detail: user.full_name,
      });
    }

    return { ok: true };
  });
}

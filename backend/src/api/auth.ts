import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { AuditService } from "../audit/service.js";
import {
  AuthenticationService,
  type AuthUser,
  type UserRow,
  requireCsrf,
} from "../auth/service.js";
import { getSettings } from "../config.js";
import type { DatabaseClient } from "../database.js";
import { getCurrentUser } from "../deps.js";
import { HttpError } from "../errors.js";
import { AppRole, AuditStatus } from "../models/enums.js";
import { getLogger } from "../observability.js";
import {
  ChangePasswordRequestSchema,
  ForgotPasswordResetRequestSchema,
  LoginRequestSchema,
  SendOtpRequestSchema,
  type UserPublic,
  VerifyAdminRegistrationRequestSchema,
  VerifyOtpRequestSchema,
} from "../schemas.js";
import {
  hashPassword,
  hashToken,
  passwordMeetsPolicy,
} from "../security/crypto.js";
import { rateLimitLogin } from "../security/ratelimit.js";
import { EmailService } from "../services/email.js";
import { parseDbDate, toBool } from "../utils/dates.js";

const logger = getLogger("auth");

export function toUserPublic(authUser: AuthUser): UserPublic {
  return {
    id: authUser.id,
    unique_identifier: authUser.unique_identifier,
    email: authUser.email,
    full_name: authUser.full_name,
    app_role: authUser.app_role,
    department_id: authUser.department_id,
    is_active: authUser.is_active,
    must_change_password: authUser.must_change_password,
    company_name: authUser.company_name,
    role_names: authUser.role_names,
    group_names: authUser.group_names,
    role_ids: authUser.role_ids,
    group_ids: authUser.group_ids,
  };
}

interface EmailOtpRow {
  [key: string]: unknown;
  id: string;
  email: string;
  otp_hash: string;
  purpose: string;
  attempts: number;
  is_used: number | boolean;
  expires_at: string | Date;
  created_at: string | Date;
}

export function registerAuthRoutes(app: FastifyInstance, db: DatabaseClient): void {
  app.post("/api/auth/register-admin/send-otp", async (request) => {
    const payload = SendOtpRequestSchema.parse(request.body);
    const email = payload.email.toLowerCase().trim();

    const existing = await db.queryOne<{ id: string }>("SELECT id FROM users WHERE email = ?", [
      email,
    ]);
    if (existing) {
      throw new HttpError(400, "An account with this email already exists");
    }

    const oneMinAgo = new Date(Date.now() - 60_000);
    const unused = await db.queryAll<EmailOtpRow>(
      "SELECT * FROM email_otps WHERE email = ? AND is_used = ? ORDER BY created_at DESC",
      [email, false],
    );
    const recent = unused.find((r) => {
      const created = parseDbDate(r.created_at);
      return created && created >= oneMinAgo;
    });
    if (recent) {
      throw new HttpError(429, "Please wait 60 seconds before requesting another code");
    }

    await db.execute("UPDATE email_otps SET is_used = ? WHERE email = ? AND is_used = ?", [
      true,
      email,
      false,
    ]);

    const otpCode = String(crypto.randomInt(100000, 1000000));
    const now = db.formatDateParam(new Date());
    const expiresAt = db.formatDateParam(new Date(Date.now() + 10 * 60_000));

    await db.execute(
      `INSERT INTO email_otps (id, email, otp_hash, purpose, attempts, is_used, expires_at, created_at)
       VALUES (?, ?, ?, 'admin_registration', 0, ?, ?, ?)`,
      [crypto.randomUUID(), email, hashToken(otpCode), false, expiresAt, now],
    );

    const emailService = new EmailService(getSettings());
    try {
      await emailService.sendOtpEmail(email, otpCode);
    } catch (err) {
      logger.error({ email, err: String(err) }, "email_send_failed");
      throw new HttpError(500, "Failed to send verification email. Please try again later.");
    }

    return { ok: true, message: "Verification code sent to your email" };
  });

  app.post("/api/auth/delete-account/send-otp", async (request) => {
    const user = await getCurrentUser(db, request);
    if (user.app_role !== AppRole.ADMIN) {
      throw new HttpError(403, "Forbidden");
    }
    const email = user.email.toLowerCase().trim();

    const oneMinAgo = new Date(Date.now() - 60_000);
    const unused = await db.queryAll<EmailOtpRow>(
      "SELECT * FROM email_otps WHERE email = ? AND is_used = ? ORDER BY created_at DESC",
      [email, false],
    );
    const recent = unused.find((r) => {
      const created = parseDbDate(r.created_at);
      return created && created >= oneMinAgo;
    });
    if (recent) {
      throw new HttpError(429, "Please wait 60 seconds before requesting another code");
    }

    await db.execute("UPDATE email_otps SET is_used = ? WHERE email = ? AND is_used = ?", [
      true,
      email,
      false,
    ]);

    const otpCode = String(crypto.randomInt(100000, 1000000));
    const now = db.formatDateParam(new Date());
    const expiresAt = db.formatDateParam(new Date(Date.now() + 10 * 60_000));

    await db.execute(
      `INSERT INTO email_otps (id, email, otp_hash, purpose, attempts, is_used, expires_at, created_at)
       VALUES (?, ?, ?, 'account_deletion', 0, ?, ?, ?)`,
      [crypto.randomUUID(), email, hashToken(otpCode), false, expiresAt, now],
    );

    const emailService = new EmailService(getSettings());
    try {
      await emailService.sendOtpEmail(email, otpCode);
    } catch (err) {
      logger.error({ email: user.email, err: String(err) }, "email_send_failed");
      throw new HttpError(500, "Failed to send verification email. Please try again later.");
    }

    return { ok: true, message: "Deletion verification code sent to your email" };
  });

  app.post("/api/auth/register-admin/verify", async (request, reply) => {
    const payload = VerifyAdminRegistrationRequestSchema.parse(request.body);
    const email = payload.email.toLowerCase().trim();
    const fullName = payload.full_name.trim();

    if (!passwordMeetsPolicy(payload.password)) {
      throw new HttpError(
        400,
        "Password must be at least 6 characters and contain a mix of letters and numbers",
      );
    }

    const existing = await db.queryOne<{ id: string }>("SELECT id FROM users WHERE email = ?", [
      email,
    ]);
    if (existing) {
      throw new HttpError(400, "An account with this email already exists");
    }

    const otpRecord = await db.queryOne<EmailOtpRow>(
      `SELECT * FROM email_otps
       WHERE email = ? AND purpose = 'admin_registration' AND is_used = ?
       ORDER BY created_at DESC LIMIT 1`,
      [email, false],
    );
    if (!otpRecord) {
      throw new HttpError(400, "No verification code was requested for this email");
    }

    const exp = parseDbDate(otpRecord.expires_at);
    if (!exp || exp < new Date()) {
      throw new HttpError(400, "Verification code has expired. Please request a new one.");
    }
    if (Number(otpRecord.attempts) >= 5) {
      await db.execute("UPDATE email_otps SET is_used = ? WHERE id = ?", [true, otpRecord.id]);
      throw new HttpError(
        400,
        "Too many invalid attempts. Please request a new verification code.",
      );
    }
    if (otpRecord.otp_hash !== hashToken(payload.otp.trim())) {
      await db.execute("UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?", [otpRecord.id]);
      throw new HttpError(400, "Invalid verification code");
    }

    await db.execute("UPDATE email_otps SET is_used = ? WHERE id = ?", [true, otpRecord.id]);

    const demoAdmin = await db.queryOne<{ id: string }>("SELECT id FROM users WHERE email = ?", [
      "admin@acme.local",
    ]);
    if (demoAdmin) {
      await db.execute("DELETE FROM users WHERE id = ?", [demoAdmin.id]);
    }

    const settings = getSettings();
    const prefix = settings.companyPrefix;
    const countRow = await db.queryOne<{ c: number | string }>(
      "SELECT COUNT(*) as c FROM users WHERE app_role = ?",
      [AppRole.ADMIN],
    );
    let totalAdmins = Number(countRow?.c ?? 0);
    let ident = `${prefix}-ADMIN-${String(totalAdmins + 1).padStart(4, "0")}`;
    while (
      await db.queryOne<{ id: string }>("SELECT id FROM users WHERE unique_identifier = ?", [ident])
    ) {
      totalAdmins += 1;
      ident = `${prefix}-ADMIN-${String(totalAdmins + 1).padStart(4, "0")}`;
    }

    const adminId = crypto.randomUUID();
    const now = db.formatDateParam(new Date());
    await db.execute("INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)", [
      adminId,
      payload.company_name.trim(),
      now,
    ]);

    const pwHash = await hashPassword(payload.password);
    await db.execute(
      `INSERT INTO users (
        id, unique_identifier, email, full_name, password_hash, app_role,
        tenant_id, department_id, is_active, must_change_password,
        permission_version, failed_login_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 1, 0, ?, ?)`,
      [adminId, ident, email, fullName, pwHash, AppRole.ADMIN, adminId, true, false, now, now],
    );

    const newAdmin = await db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [adminId]);
    if (!newAdmin) throw new HttpError(500, "Unable to process request");

    const auth = new AuthenticationService(db, settings);
    await auth.issueSession(reply, newAdmin);
    const authUser = await auth.toAuthUser(newAdmin);

    const reqId = (request.headers["x-request-id"] as string | undefined) || "register";
    await new AuditService(db).record({
      actorUserId: newAdmin.id,
      tenantId: newAdmin.tenant_id,
      action: "register_admin",
      requestId: reqId,
      status: AuditStatus.SUCCESS,
      ip: request.ip ?? null,
      secret: settings.sessionSecret,
    });

    return { user: toUserPublic(authUser) };
  });

  app.post("/api/auth/forgot-password/send-otp", async (request) => {
    const payload = SendOtpRequestSchema.parse(request.body);
    const email = payload.email.toLowerCase().trim();

    const existing = await db.queryOne<UserRow>("SELECT * FROM users WHERE email = ?", [email]);
    if (!existing || existing.app_role !== AppRole.ADMIN) {
      return { ok: true, message: "If an admin account exists, a code was sent" };
    }

    const oneMinAgo = new Date(Date.now() - 60_000);
    const unused = await db.queryAll<EmailOtpRow>(
      "SELECT * FROM email_otps WHERE email = ? AND is_used = ? ORDER BY created_at DESC",
      [email, false],
    );
    const recent = unused.find((r) => {
      const created = parseDbDate(r.created_at);
      return created && created >= oneMinAgo;
    });
    if (recent) {
      throw new HttpError(429, "Please wait 60 seconds before requesting another code");
    }

    await db.execute("UPDATE email_otps SET is_used = ? WHERE email = ? AND is_used = ?", [
      true,
      email,
      false,
    ]);

    const otpCode = String(crypto.randomInt(100000, 1000000));
    const now = db.formatDateParam(new Date());
    const expiresAt = db.formatDateParam(new Date(Date.now() + 10 * 60_000));

    await db.execute(
      `INSERT INTO email_otps (id, email, otp_hash, purpose, attempts, is_used, expires_at, created_at)
       VALUES (?, ?, ?, 'password_reset', 0, ?, ?, ?)`,
      [crypto.randomUUID(), email, hashToken(otpCode), false, expiresAt, now],
    );

    const emailService = new EmailService(getSettings());
    try {
      await emailService.sendOtpEmail(email, otpCode);
    } catch (err) {
      logger.error({ email: payload.email, err: String(err) }, "email_send_failed");
      throw new HttpError(500, "Failed to send verification email. Please try again later.");
    }

    return { ok: true, message: "Verification code sent to your email" };
  });

  app.post("/api/auth/forgot-password/verify-otp", async (request) => {
    const payload = VerifyOtpRequestSchema.parse(request.body);
    const email = payload.email.toLowerCase().trim();

    const existing = await db.queryOne<UserRow>("SELECT * FROM users WHERE email = ?", [email]);
    if (!existing || existing.app_role !== AppRole.ADMIN) {
      throw new HttpError(400, "Invalid request");
    }

    const otpRecord = await db.queryOne<EmailOtpRow>(
      `SELECT * FROM email_otps
       WHERE email = ? AND purpose = 'password_reset' AND is_used = ?
       ORDER BY created_at DESC LIMIT 1`,
      [email, false],
    );
    if (!otpRecord) {
      throw new HttpError(400, "No verification code was requested for this email");
    }

    const exp = parseDbDate(otpRecord.expires_at);
    if (!exp || exp < new Date()) {
      throw new HttpError(400, "Verification code has expired. Please request a new one.");
    }
    if (Number(otpRecord.attempts) >= 5) {
      await db.execute("UPDATE email_otps SET is_used = ? WHERE id = ?", [true, otpRecord.id]);
      throw new HttpError(
        400,
        "Too many invalid attempts. Please request a new verification code.",
      );
    }
    if (otpRecord.otp_hash !== hashToken(payload.otp.trim())) {
      await db.execute("UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?", [otpRecord.id]);
      throw new HttpError(400, "Invalid verification code");
    }

    return { ok: true, message: "Code verified" };
  });

  app.post("/api/auth/forgot-password/reset", async (request) => {
    const payload = ForgotPasswordResetRequestSchema.parse(request.body);
    const email = payload.email.toLowerCase().trim();

    const existing = await db.queryOne<UserRow>("SELECT * FROM users WHERE email = ?", [email]);
    if (!existing || existing.app_role !== AppRole.ADMIN) {
      throw new HttpError(400, "Invalid request");
    }

    const otpRecord = await db.queryOne<EmailOtpRow>(
      `SELECT * FROM email_otps
       WHERE email = ? AND purpose = 'password_reset' AND is_used = ?
       ORDER BY created_at DESC LIMIT 1`,
      [email, false],
    );
    if (!otpRecord) {
      throw new HttpError(400, "No verification code was requested for this email");
    }

    const exp = parseDbDate(otpRecord.expires_at);
    if (!exp || exp < new Date()) {
      throw new HttpError(400, "Verification code has expired. Please request a new one.");
    }
    if (Number(otpRecord.attempts) >= 5) {
      await db.execute("UPDATE email_otps SET is_used = ? WHERE id = ?", [true, otpRecord.id]);
      throw new HttpError(
        400,
        "Too many invalid attempts. Please request a new verification code.",
      );
    }
    if (otpRecord.otp_hash !== hashToken(payload.otp.trim())) {
      await db.execute("UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?", [otpRecord.id]);
      throw new HttpError(400, "Invalid verification code");
    }

    const settings = getSettings();
    const auth = new AuthenticationService(db, settings);
    await auth.resetPassword(existing, payload.new_password, false);
    await db.execute("UPDATE email_otps SET is_used = ? WHERE id = ?", [true, otpRecord.id]);

    const reqId = (request.headers["x-request-id"] as string | undefined) || "reset";
    await new AuditService(db).record({
      actorUserId: existing.id,
      tenantId: existing.tenant_id,
      action: "reset_password",
      requestId: reqId,
      status: AuditStatus.SUCCESS,
      ip: request.ip ?? null,
      secret: settings.sessionSecret,
    });

    return { ok: true, message: "Password successfully reset" };
  });

  app.post("/api/auth/login", async (request, reply) => {
    const payload = LoginRequestSchema.parse(request.body);
    const host = request.ip || "unknown";
    rateLimitLogin(host);

    const settings = getSettings();
    const clientKey = `${payload.identifier.toLowerCase()}|${host}`;
    const auth = new AuthenticationService(db, settings);
    const user = await auth.authenticate(
      payload.identifier,
      payload.password,
      clientKey,
      payload.company_name,
    );
    await auth.issueSession(reply, user);
    const authUser = await auth.toAuthUser(user);

    const reqId = (request.headers["x-request-id"] as string | undefined) || "login";
    await new AuditService(db).record({
      actorUserId: user.id,
      tenantId: user.tenant_id,
      action: "login",
      requestId: reqId,
      status: AuditStatus.SUCCESS,
      ip: request.ip ?? null,
      secret: settings.sessionSecret,
    });

    return { user: toUserPublic(authUser) };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    requireCsrf(request);
    await new AuthenticationService(db).logout(request, reply);
    return { ok: true };
  });

  app.post("/api/auth/refresh", async (request, reply) => {
    requireCsrf(request);
    await new AuthenticationService(db).refreshSession(request, reply);
    return { ok: true };
  });

  app.get("/api/auth/me", async (request) => {
    const user = await getCurrentUser(db, request);
    return toUserPublic(user);
  });

  app.post("/api/auth/change-password", async (request, reply) => {
    const payload = ChangePasswordRequestSchema.parse(request.body);
    const user = await getCurrentUser(db, request);
    requireCsrf(request);

    const dbUser = await db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [user.id]);
    if (!dbUser) {
      throw new HttpError(401, "Unauthorized");
    }
    const auth = new AuthenticationService(db);
    await auth.changePassword(dbUser, payload.current_password, payload.new_password);
    const updatedUser = await db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [user.id]);
    await auth.issueSession(reply, updatedUser ?? dbUser);

    const reqId = (request.headers["x-request-id"] as string | undefined) || dbUser.app_role;
    await new AuditService(db).record({
      actorUserId: dbUser.id,
      tenantId: dbUser.tenant_id,
      action: "change_password",
      requestId: reqId,
      status: AuditStatus.SUCCESS,
      detail: dbUser.full_name,
      ip: request.ip ?? null,
      secret: getSettings().sessionSecret,
    });
    return { ok: true };
  });

  // Unused helper reference kept clean
  void toBool;
}

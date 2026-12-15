import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Settings } from "../config.js";
import { getSettings } from "../config.js";
import type { DatabaseClient, DbRow } from "../database.js";
import { HttpError } from "../errors.js";
import { AppRole } from "../models/enums.js";
import {
  createAccessToken,
  createRefreshTokenValue,
  decodeToken,
  hashPassword,
  hashToken,
  newCsrfToken,
  passwordMeetsPolicy,
  verifyPassword,
} from "../security/crypto.js";
import { loginThrottle } from "../security/throttle.js";
import { parseDbDate, toBool } from "../utils/dates.js";

export const ACCESS_COOKIE = "access_token";
export const REFRESH_COOKIE = "refresh_token";
export const CSRF_COOKIE = "csrf_token";
export const GENERIC_AUTH_ERROR = "Invalid credentials";

export interface UserRow extends DbRow {
  id: string;
  unique_identifier: string;
  email: string;
  full_name: string;
  password_hash: string;
  app_role: string;
  tenant_id: string | null;
  department_id: string | null;
  is_active: number | boolean;
  must_change_password: number | boolean;
  permission_version: number;
  failed_login_count: number;
  locked_until: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
  last_login_at: string | Date | null;
}

export interface AuthUser {
  id: string;
  unique_identifier: string;
  email: string;
  full_name: string;
  app_role: string;
  department_id: string | null;
  is_active: boolean;
  must_change_password: boolean;
  permission_version: number;
  tenant_id: string | null;
  company_name: string | null;
  role_ids: string[];
  role_names: string[];
  group_ids: string[];
  group_names: string[];
}

export class AuthenticationService {
  private readonly settings: Settings;

  constructor(
    private readonly db: DatabaseClient,
    settings?: Settings,
  ) {
    this.settings = settings ?? getSettings();
  }

  async loadUserByLogin(identifier: string): Promise<UserRow | null> {
    const ident = identifier.trim();
    const byIdent = await this.db.queryOne<UserRow>(
      "SELECT * FROM users WHERE unique_identifier = ?",
      [ident],
    );
    if (byIdent) return byIdent;
    return this.db.queryOne<UserRow>("SELECT * FROM users WHERE email = ?", [ident.toLowerCase()]);
  }

  async authenticate(
    identifier: string,
    password: string,
    clientKey: string,
    companyName?: string | null,
  ): Promise<UserRow> {
    const settings = this.settings;
    if (loginThrottle.isLimited(clientKey, settings.loginMaxAttempts, settings.loginLockoutSeconds)) {
      throw new HttpError(429, "Too many attempts");
    }

    const user = await this.loadUserByLogin(identifier);
    const valid = user !== null && (await verifyPassword(password, user.password_hash));
    if (!user || !valid) {
      loginThrottle.registerFailure(clientKey);
      if (user !== null) {
        const nextFailed = Number(user.failed_login_count ?? 0) + 1;
        let lockedUntil: Date | string | null = user.locked_until ? parseDbDate(user.locked_until) : null;
        if (nextFailed >= settings.loginMaxAttempts) {
          lockedUntil = this.db.formatDateParam(new Date(Date.now() + settings.loginLockoutSeconds * 1000));
        } else if (lockedUntil) {
          lockedUntil = this.db.formatDateParam(lockedUntil);
        }
        await this.db.execute(
          "UPDATE users SET failed_login_count = ?, locked_until = ?, updated_at = ? WHERE id = ?",
          [nextFailed, lockedUntil, this.db.formatDateParam(new Date()), user.id],
        );
      }
      throw new HttpError(401, GENERIC_AUTH_ERROR);
    }

    const lockedUntil = parseDbDate(user.locked_until);
    if (lockedUntil && lockedUntil > new Date()) {
      throw new HttpError(429, "Too many attempts");
    }

    if (!toBool(user.is_active)) {
      loginThrottle.registerFailure(clientKey);
      throw new HttpError(401, GENERIC_AUTH_ERROR);
    }

    if (user.app_role === AppRole.EMPLOYEE) {
      if (!companyName) {
        loginThrottle.registerFailure(clientKey);
        throw new HttpError(401, "Company name is required for employee login");
      }
      const tenant = user.tenant_id
        ? await this.db.queryOne<{ id: string; name: string }>(
            "SELECT id, name FROM tenants WHERE id = ?",
            [user.tenant_id],
          )
        : null;
      if (!tenant || tenant.name.trim().toLowerCase() !== companyName.trim().toLowerCase()) {
        loginThrottle.registerFailure(clientKey);
        throw new HttpError(401, GENERIC_AUTH_ERROR);
      }
    }

    const now = this.db.formatDateParam(new Date());
    await this.db.execute(
      "UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?",
      [now, now, user.id],
    );
    loginThrottle.registerSuccess(clientKey);

    const updated = await this.db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [user.id]);
    return updated ?? user;
  }

  async issueSession(reply: FastifyReply, user: UserRow): Promise<void> {
    const access = createAccessToken(
      this.settings,
      user.id,
      user.app_role,
      Number(user.permission_version),
    );
    const refresh = createRefreshTokenValue();
    const csrf = newCsrfToken();
    const expires = new Date(Date.now() + this.settings.refreshTokenDays * 86400 * 1000);
    const now = this.db.formatDateParam(new Date());

    await this.db.execute(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, revoked, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        user.id,
        hashToken(refresh),
        this.db.formatDateParam(expires),
        false,
        now,
      ],
    );

    this.setAuthCookies(reply, access, refresh, csrf);
  }

  async refreshSession(request: FastifyRequest, reply: FastifyReply): Promise<UserRow> {
    const raw = request.cookies[REFRESH_COOKIE];
    if (!raw) {
      throw new HttpError(401, "Unauthorized");
    }
    const record = await this.db.queryOne<{
      id: string;
      user_id: string;
      expires_at: string | Date;
      revoked: number | boolean;
    }>(
      "SELECT id, user_id, expires_at, revoked FROM refresh_tokens WHERE token_hash = ? AND revoked = ?",
      [hashToken(raw), false],
    );
    if (!record) {
      throw new HttpError(401, "Unauthorized");
    }
    const exp = parseDbDate(record.expires_at);
    if (!exp || exp < new Date()) {
      throw new HttpError(401, "Unauthorized");
    }
    const user = await this.db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [record.user_id]);
    if (!user || !toBool(user.is_active)) {
      await this.db.execute("UPDATE refresh_tokens SET revoked = ? WHERE id = ?", [true, record.id]);
      throw new HttpError(401, "Unauthorized");
    }
    await this.db.execute("UPDATE refresh_tokens SET revoked = ? WHERE id = ?", [true, record.id]);
    await this.issueSession(reply, user);
    return user;
  }

  async logout(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const raw = request.cookies[REFRESH_COOKIE];
    if (raw) {
      await this.db.execute("UPDATE refresh_tokens SET revoked = ? WHERE token_hash = ?", [
        true,
        hashToken(raw),
      ]);
    }
    this.clearCookies(reply);
  }

  async changePassword(user: UserRow, currentPassword: string, newPassword: string): Promise<void> {
    if (!(await verifyPassword(currentPassword, user.password_hash))) {
      throw new HttpError(401, "Invalid credentials");
    }
    if (!passwordMeetsPolicy(newPassword)) {
      throw new HttpError(
        400,
        "Password must be at least 6 characters and contain a mix of letters and numbers",
      );
    }
    const hashed = await hashPassword(newPassword);
    const now = this.db.formatDateParam(new Date());
    await this.db.execute(
      `UPDATE users
       SET password_hash = ?, must_change_password = ?, permission_version = permission_version + 1, updated_at = ?
       WHERE id = ?`,
      [hashed, false, now, user.id],
    );
    await this.revokeAllRefresh(user.id);
  }

  async resetPassword(user: UserRow, newPassword: string, forceChange = true): Promise<void> {
    if (!passwordMeetsPolicy(newPassword)) {
      throw new HttpError(
        400,
        "Password must be at least 6 characters and contain a mix of letters and numbers",
      );
    }
    const hashed = await hashPassword(newPassword);
    const now = this.db.formatDateParam(new Date());
    await this.db.execute(
      `UPDATE users
       SET password_hash = ?, must_change_password = ?, permission_version = permission_version + 1, updated_at = ?
       WHERE id = ?`,
      [hashed, forceChange, now, user.id],
    );
    await this.revokeAllRefresh(user.id);
  }

  async disableUser(user: UserRow, active: boolean): Promise<void> {
    const now = this.db.formatDateParam(new Date());
    await this.db.execute(
      `UPDATE users
       SET is_active = ?, permission_version = permission_version + 1, updated_at = ?
       WHERE id = ?`,
      [active, now, user.id],
    );
    if (!active) {
      await this.revokeAllRefresh(user.id);
    }
  }

  async toAuthUser(user: UserRow): Promise<AuthUser> {
    const tenant = user.tenant_id
      ? await this.db.queryOne<{ id: string; name: string }>(
          "SELECT id, name FROM tenants WHERE id = ?",
          [user.tenant_id],
        )
      : null;

    const roles = await this.db.queryAll<{ role_id: string; name: string }>(
      `SELECT ur.role_id, r.name
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ?`,
      [user.id],
    );

    const groups = await this.db.queryAll<{ group_id: string; name: string }>(
      `SELECT ug.group_id, g.name
       FROM user_groups ug
       JOIN groups g ON g.id = ug.group_id
       WHERE ug.user_id = ?`,
      [user.id],
    );

    const dept = user.department_id
      ? await this.db.queryOne<{ id: string; name: string }>(
          "SELECT id, name FROM departments WHERE id = ?",
          [user.department_id],
        )
      : null;

    const roleNames = roles.map((r) => r.name);
    if (dept) {
      roleNames.push(dept.name);
    }

    return {
      id: user.id,
      unique_identifier: user.unique_identifier,
      email: user.email,
      full_name: user.full_name,
      app_role: user.app_role,
      department_id: user.department_id,
      is_active: toBool(user.is_active),
      must_change_password: toBool(user.must_change_password),
      permission_version: Number(user.permission_version),
      tenant_id: user.tenant_id || user.id,
      company_name: tenant ? tenant.name : null,
      role_ids: roles.map((r) => r.role_id),
      role_names: roleNames,
      group_ids: groups.map((g) => g.group_id),
      group_names: groups.map((g) => g.name),
    };
  }

  private async revokeAllRefresh(userId: string): Promise<void> {
    await this.db.execute("UPDATE refresh_tokens SET revoked = ? WHERE user_id = ?", [true, userId]);
  }

  private cookieOpts(httpOnly: boolean, maxAgeSeconds: number) {
    const opts: {
      httpOnly: boolean;
      secure: boolean;
      sameSite: "lax" | "strict" | "none";
      path: string;
      maxAge: number;
      domain?: string;
    } = {
      httpOnly,
      secure: this.settings.cookieSecure,
      sameSite: this.settings.cookieSamesite,
      path: "/",
      maxAge: maxAgeSeconds,
    };
    if (this.settings.cookieDomain) {
      opts.domain = this.settings.cookieDomain;
    }
    return opts;
  }

  private setAuthCookies(
    reply: FastifyReply,
    access: string,
    refresh: string,
    csrf: string,
  ): void {
    reply.setCookie(ACCESS_COOKIE, access, this.cookieOpts(true, this.settings.accessTokenMinutes * 60));
    reply.setCookie(REFRESH_COOKIE, refresh, this.cookieOpts(true, this.settings.refreshTokenDays * 86400));
    reply.setCookie(CSRF_COOKIE, csrf, this.cookieOpts(false, this.settings.refreshTokenDays * 86400));
  }

  clearCookies(reply: FastifyReply): void {
    for (const name of [ACCESS_COOKIE, REFRESH_COOKIE, CSRF_COOKIE]) {
      reply.clearCookie(name, { path: "/" });
    }
  }
}

export async function currentUserFromRequest(
  db: DatabaseClient,
  request: FastifyRequest,
  settings: Settings,
): Promise<AuthUser> {
  let token = request.cookies[ACCESS_COOKIE];
  if (!token) {
    const auth = request.headers.authorization || "";
    if (auth.startsWith("Bearer ")) {
      token = auth.slice(7);
    }
  }
  if (!token) {
    throw new HttpError(401, "Unauthorized");
  }
  const payload = decodeToken(settings, token);
  if (!payload || payload.type !== "access") {
    throw new HttpError(401, "Unauthorized");
  }
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  if (!sub) {
    throw new HttpError(401, "Unauthorized");
  }
  const user = await db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [sub]);
  if (!user || !toBool(user.is_active)) {
    throw new HttpError(401, "Unauthorized");
  }
  const tv = typeof payload.tv === "number" ? payload.tv : Number(payload.tv ?? -1);
  if (tv !== Number(user.permission_version)) {
    throw new HttpError(401, "Unauthorized");
  }
  return new AuthenticationService(db, settings).toAuthUser(user);
}

export function requireCsrf(request: FastifyRequest): void {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) {
    return;
  }
  const cookie = request.cookies[CSRF_COOKIE];
  const headerRaw = request.headers["x-csrf-token"];
  const header = Array.isArray(headerRaw) ? headerRaw[0] : headerRaw;
  if (!cookie || !header || cookie !== header) {
    throw new HttpError(403, "Forbidden");
  }
}

export function requireAdmin(user: AuthUser): void {
  if (user.app_role !== AppRole.ADMIN) {
    throw new HttpError(403, "Forbidden");
  }
}

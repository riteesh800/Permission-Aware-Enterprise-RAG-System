import crypto from "node:crypto";
import { AuthenticationService, type UserRow } from "../auth/service.js";
import { AuthorizationService, type DocumentRow } from "../authorization/service.js";
import { getSettings } from "../config.js";
import type { DatabaseClient } from "../database.js";
import { HttpError } from "../errors.js";
import { IngestionStatus } from "../models/enums.js";
import {
  generateUniqueIdentifier,
  hashPassword,
  passwordMeetsPolicy,
} from "../security/crypto.js";

export interface CreateUserInput {
  email: string;
  fullName: string;
  password: string;
  departmentId: string | null;
  appRole: string;
  uniqueIdentifier: string | null;
  mustChangePassword: boolean;
  tenantId?: string | null;
}

export interface PatchUserInput {
  full_name?: string | null;
  email?: string | null;
  department_id?: string | null;
  is_active?: boolean | null;
  must_change_password?: boolean | null;
  app_role?: string | null;
  role_ids?: string[] | null;
  group_ids?: string[] | null;
}

export class UserService {
  constructor(private readonly db: DatabaseClient) {}

  async createUser(input: CreateUserInput): Promise<UserRow> {
    if (!passwordMeetsPolicy(input.password)) {
      throw new HttpError(
        400,
        "Password must be 6 characters or more and contain a mix of letters and numbers",
      );
    }
    if (!["ADMIN", "EMPLOYEE"].includes(input.appRole)) {
      throw new HttpError(400, "Invalid role");
    }
    if (input.appRole === "EMPLOYEE" && !input.departmentId) {
      throw new HttpError(400, "Employees must belong to a department");
    }
    const emailNorm = input.email.toLowerCase();
    const existing = await this.db.queryOne<{ id: string }>(
      "SELECT id FROM users WHERE email = ?",
      [emailNorm],
    );
    if (existing) {
      throw new HttpError(400, "Unable to create user");
    }

    const prefix = getSettings().companyPrefix;
    let ident = input.uniqueIdentifier || generateUniqueIdentifier(prefix);
    const existingIdent = await this.db.queryOne<{ id: string }>(
      "SELECT id FROM users WHERE unique_identifier = ?",
      [ident],
    );
    if (existingIdent) {
      ident = generateUniqueIdentifier(prefix);
    }

    const id = crypto.randomUUID();
    const now = this.db.formatDateParam(new Date());
    const pwHash = await hashPassword(input.password);

    await this.db.execute(
      `INSERT INTO users (
        id, unique_identifier, email, full_name, password_hash, app_role,
        tenant_id, department_id, is_active, must_change_password,
        permission_version, failed_login_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
      [
        id,
        ident,
        emailNorm,
        input.fullName,
        pwHash,
        input.appRole,
        input.tenantId ?? null,
        input.departmentId ?? null,
        true,
        input.mustChangePassword,
        now,
        now,
      ],
    );

    const created = await this.db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
    if (!created) {
      throw new HttpError(500, "Unable to process request");
    }
    return created;
  }

  async patchUser(user: UserRow, data: PatchUserInput): Promise<UserRow> {
    let fullName = user.full_name;
    let email = user.email;
    let departmentId = user.department_id;
    let appRole = user.app_role;
    let mustChange = user.must_change_password;
    let permVersion = Number(user.permission_version);

    if (data.full_name !== undefined && data.full_name !== null) {
      fullName = data.full_name;
    }
    if (data.email !== undefined && data.email !== null) {
      email = data.email.toLowerCase();
    }
    if ("department_id" in data) {
      if (user.app_role === "EMPLOYEE" && !data.department_id) {
        throw new HttpError(400, "Employees must belong to a department");
      }
      departmentId = data.department_id ?? null;
    }
    if (data.app_role !== undefined && data.app_role !== null) {
      if (!["ADMIN", "EMPLOYEE"].includes(data.app_role)) {
        throw new HttpError(400, "Invalid role");
      }
      appRole = data.app_role;
    }
    if (data.must_change_password !== undefined && data.must_change_password !== null) {
      mustChange = data.must_change_password;
    }
    if (data.is_active !== undefined && data.is_active !== null) {
      await new AuthenticationService(this.db).disableUser(user, data.is_active);
      // Reload permission_version incremented by disableUser
      const refreshed = await this.db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [user.id]);
      if (refreshed) permVersion = Number(refreshed.permission_version);
    }
    if (data.role_ids !== undefined && data.role_ids !== null) {
      await this.db.execute("DELETE FROM user_roles WHERE user_id = ?", [user.id]);
      for (const rid of data.role_ids) {
        await this.db.execute("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)", [
          user.id,
          rid,
        ]);
      }
      permVersion += 1;
    }
    if (data.group_ids !== undefined && data.group_ids !== null) {
      await this.db.execute("DELETE FROM user_groups WHERE user_id = ?", [user.id]);
      for (const gid of data.group_ids) {
        await this.db.execute("INSERT INTO user_groups (user_id, group_id) VALUES (?, ?)", [
          user.id,
          gid,
        ]);
      }
      permVersion += 1;
    }

    const now = this.db.formatDateParam(new Date());
    await this.db.execute(
      `UPDATE users
       SET full_name = ?, email = ?, department_id = ?, app_role = ?,
           must_change_password = ?, permission_version = ?, updated_at = ?
       WHERE id = ?`,
      [fullName, email, departmentId, appRole, mustChange, permVersion, now, user.id],
    );

    const updated = await this.db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [user.id]);
    return updated ?? user;
  }

  async accessSummary(user: UserRow): Promise<{
    department_id: string | null;
    authorized_document_count: number;
  }> {
    const authUser = await new AuthenticationService(this.db).toAuthUser(user);
    const authz = new AuthorizationService(this.db);
    const docs = user.tenant_id
      ? await this.db.queryAll<DocumentRow>(
          `SELECT * FROM documents
           WHERE ingestion_status = ? AND (tenant_id = ? OR tenant_id IS NULL)`,
          [IngestionStatus.COMPLETED, user.tenant_id],
        )
      : await this.db.queryAll<DocumentRow>(
          `SELECT * FROM documents WHERE ingestion_status = ?`,
          [IngestionStatus.COMPLETED],
        );

    let count = 0;
    for (const d of docs) {
      if (await authz.canReadDocument(authUser, d)) {
        count += 1;
      }
    }
    return {
      department_id: user.department_id,
      authorized_document_count: count,
    };
  }
}

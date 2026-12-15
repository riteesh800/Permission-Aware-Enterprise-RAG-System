import type { AuthUser } from "../auth/service.js";
import type { DatabaseClient, DbRow } from "../database.js";
import { AclPermission, IngestionStatus, PrincipalType } from "../models/enums.js";
import { toBool } from "../utils/dates.js";

export interface DocumentRow extends DbRow {
  id: string;
  external_id: string;
  filename: string;
  title: string;
  document_type: string;
  tenant_id: string | null;
  owner_user_id: string | null;
  department_id: string | null;
  classification: string;
  storage_path: string;
  checksum: string;
  version: number;
  permission_version: number;
  ingestion_status: string;
  ingestion_error: string | null;
  is_searchable: number | boolean;
  created_at: string | Date;
  updated_at: string | Date;
}

export interface DocumentAclRow extends DbRow {
  id: string;
  document_id: string;
  principal_type: string;
  principal_id: string | null;
  permission: string;
  department_scoped: number | boolean;
  created_at?: string | Date;
}

export interface AuthorizationContext {
  user_id: string;
  role_ids: string[];
  role_names: string[];
  group_ids: string[];
  group_names: string[];
  department_id: string | null;
  is_admin: boolean;
  permission_version: number;
  tenant_id: string | null;
}

export interface AccessDecision {
  allowed: boolean;
  reason: string;
}

export class AuthorizationService {
  constructor(private readonly db: DatabaseClient) {}

  contextFor(user: AuthUser): AuthorizationContext {
    return {
      user_id: user.id,
      role_ids: [...user.role_ids],
      role_names: user.role_names.map((n) => n.toLowerCase()),
      group_ids: [...user.group_ids],
      group_names: user.group_names.map((n) => n.toLowerCase()),
      department_id: user.department_id,
      is_admin: user.app_role === "ADMIN",
      permission_version: user.permission_version,
      tenant_id: user.tenant_id,
    };
  }

  async canReadDocument(
    user: AuthUser,
    document: DocumentRow,
    acls?: DocumentAclRow[],
  ): Promise<boolean> {
    const decision = await this.decide(this.contextFor(user), document, acls);
    return decision.allowed;
  }

  async decide(
    ctx: AuthorizationContext,
    document: DocumentRow,
    preloadedAcls?: DocumentAclRow[],
  ): Promise<AccessDecision> {
    if (document.tenant_id && document.tenant_id !== ctx.tenant_id) {
      return { allowed: false, reason: "cross_tenant_denied" };
    }
    if (document.ingestion_status === IngestionStatus.DISABLED) {
      return { allowed: false, reason: "disabled" };
    }
    if (!toBool(document.is_searchable) && document.ingestion_status !== IngestionStatus.COMPLETED) {
      return { allowed: false, reason: "not_searchable" };
    }

    let acls = preloadedAcls;
    if (!acls || acls.length === 0) {
      acls = await this.db.queryAll<DocumentAclRow>(
        "SELECT * FROM document_acl WHERE document_id = ?",
        [document.id],
      );
    }

    if (this.denied(ctx, document, acls)) {
      return { allowed: false, reason: "explicit_deny" };
    }
    if (document.owner_user_id && document.owner_user_id === ctx.user_id) {
      return { allowed: true, reason: "owner" };
    }
    if (this.allowed(ctx, document, acls)) {
      return { allowed: true, reason: "acl_allow" };
    }
    return { allowed: false, reason: "no_matching_acl" };
  }

  async filterDocuments(user: AuthUser, documents: DocumentRow[]): Promise<DocumentRow[]> {
    const ctx = this.contextFor(user);
    const out: DocumentRow[] = [];
    for (const doc of documents) {
      if ((await this.decide(ctx, doc)).allowed) {
        out.push(doc);
      }
    }
    return out;
  }

  async allowedDocumentIdsSubquery(user: AuthUser): Promise<string[]> {
    const ctx = this.contextFor(user);
    const docs = user.tenant_id
      ? await this.db.queryAll<DocumentRow>(
          `SELECT * FROM documents
           WHERE is_searchable = ? AND ingestion_status = ?
             AND (tenant_id = ? OR tenant_id IS NULL)`,
          [true, IngestionStatus.COMPLETED, user.tenant_id],
        )
      : await this.db.queryAll<DocumentRow>(
          `SELECT * FROM documents
           WHERE is_searchable = ? AND ingestion_status = ?`,
          [true, IngestionStatus.COMPLETED],
        );

    if (docs.length === 0) return [];

    const docIds = docs.map((d) => d.id);
    const placeholders = docIds.map(() => "?").join(", ");
    const allAcls = await this.db.queryAll<DocumentAclRow>(
      `SELECT * FROM document_acl WHERE document_id IN (${placeholders})`,
      docIds,
    );
    const aclsByDoc = new Map<string, DocumentAclRow[]>();
    for (const acl of allAcls) {
      let arr = aclsByDoc.get(acl.document_id);
      if (!arr) {
        arr = [];
        aclsByDoc.set(acl.document_id, arr);
      }
      arr.push(acl);
    }

    const allowedIds: string[] = [];
    for (const doc of docs) {
      const decision = await this.decide(ctx, doc, aclsByDoc.get(doc.id) ?? []);
      if (decision.allowed) {
        allowedIds.push(doc.id);
      }
    }
    return allowedIds;
  }

  private principalMatches(
    ctx: AuthorizationContext,
    document: DocumentRow,
    acl: DocumentAclRow,
  ): boolean {
    const ptype = acl.principal_type;
    const pid = acl.principal_id;
    if (ptype === PrincipalType.PUBLIC) {
      return true;
    }
    if (ptype === PrincipalType.USER) {
      return pid === ctx.user_id;
    }
    if (ptype === PrincipalType.ROLE) {
      const match = pid !== null && ctx.role_ids.includes(pid);
      if (match && toBool(acl.department_scoped)) {
        return ctx.department_id !== null && ctx.department_id === document.department_id;
      }
      return match;
    }
    if (ptype === PrincipalType.GROUP) {
      return pid !== null && ctx.group_ids.includes(pid);
    }
    if (ptype === PrincipalType.DEPARTMENT) {
      return pid !== null && pid === ctx.department_id;
    }
    return false;
  }

  private denied(ctx: AuthorizationContext, document: DocumentRow, acls: DocumentAclRow[]): boolean {
    return acls.some(
      (acl) =>
        acl.permission === AclPermission.DENY_READ &&
        this.principalMatches(ctx, document, acl),
    );
  }

  private allowed(ctx: AuthorizationContext, document: DocumentRow, acls: DocumentAclRow[]): boolean {
    return acls.some(
      (acl) =>
        acl.permission === AclPermission.READ &&
        this.principalMatches(ctx, document, acl),
    );
  }
}

import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthenticationService, type UserRow } from "../../src/auth/service.js";
import { AuthorizationService, type DocumentRow } from "../../src/authorization/service.js";
import { AclPermission, PrincipalType } from "../../src/models/enums.js";
import { setupTestContext, teardownTestContext, type TestContext } from "../helpers.js";

describe("Unit: Authorization", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setupTestContext();
  });

  afterEach(async () => {
    await teardownTestContext(ctx);
  });

  it("test_access_matrix", async () => {
    const cases: Record<string, Record<string, boolean>> = {
      "Public Company Policy": {
        "ACME-100001": true,
        "ACME-100002": true,
        "ACME-100003": true,
        "ACME-100004": true,
      },
      "Engineering Architecture": {
        "ACME-100001": true,
        "ACME-100002": false,
        "ACME-100003": false,
        "ACME-100004": true,
      },
      "Finance Salary Report": {
        "ACME-100001": false,
        "ACME-100002": true,
        "ACME-100003": false,
        "ACME-100004": false,
      },
      "HR Employee Report": {
        "ACME-100001": false,
        "ACME-100002": false,
        "ACME-100003": true,
        "ACME-100004": false,
      },
      "Alice Private Review": {
        "ACME-100001": true,
        "ACME-100002": false,
        "ACME-100003": true,
        "ACME-100004": false,
      },
      "Bob Private Review": {
        "ACME-100001": false,
        "ACME-100002": true,
        "ACME-100003": true,
        "ACME-100004": false,
      },
      "Manager Strategy": {
        "ACME-100001": false,
        "ACME-100002": false,
        "ACME-100003": false,
        "ACME-100004": true,
      },
    };

    const authSvc = new AuthenticationService(ctx.db);
    const authz = new AuthorizationService(ctx.db);

    for (const [title, matrix] of Object.entries(cases)) {
      const doc = await ctx.db.queryOne<DocumentRow>("SELECT * FROM documents WHERE title = ?", [
        title,
      ]);
      expect(doc).not.toBeNull();
      for (const [ident, expected] of Object.entries(matrix)) {
        const user = await ctx.db.queryOne<UserRow>(
          "SELECT * FROM users WHERE unique_identifier = ?",
          [ident],
        );
        expect(user).not.toBeNull();
        const authUser = await authSvc.toAuthUser(user!);
        expect(await authz.canReadDocument(authUser, doc!), `${ident} ${title}`).toBe(expected);
      }
    }
  });

  it("test_deny_overrides_allow", async () => {
    const alice = await ctx.db.queryOne<UserRow>(
      "SELECT * FROM users WHERE unique_identifier = ?",
      ["ACME-100001"],
    );
    const doc = await ctx.db.queryOne<DocumentRow>("SELECT * FROM documents WHERE title = ?", [
      "Public Company Policy",
    ]);
    expect(alice).not.toBeNull();
    expect(doc).not.toBeNull();

    const denyId = crypto.randomUUID();
    await ctx.db.execute(
      `INSERT INTO document_acl (id, document_id, principal_type, principal_id, permission, department_scoped)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [denyId, doc!.id, PrincipalType.USER, alice!.id, AclPermission.DENY_READ, false],
    );

    const authUser = await new AuthenticationService(ctx.db).toAuthUser(alice!);
    expect(await new AuthorizationService(ctx.db).canReadDocument(authUser, doc!)).toBe(false);

    await ctx.db.execute("DELETE FROM document_acl WHERE id = ?", [denyId]);
  });
});

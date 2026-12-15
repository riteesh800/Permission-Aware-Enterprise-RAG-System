import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthenticationService, type UserRow } from "../../src/auth/service.js";
import { buildAuthorizedContext } from "../../src/retrieval/context.js";
import { Retriever } from "../../src/retrieval/retriever.js";
import { setupTestContext, teardownTestContext, type TestContext } from "../helpers.js";

describe("Security: Context Invariant", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setupTestContext();
  });

  afterEach(async () => {
    await teardownTestContext(ctx);
  });

  it("test_unauthorized_chunks_never_enter_context", async () => {
    const alice = await ctx.db.queryOne<UserRow>(
      "SELECT * FROM users WHERE unique_identifier = ?",
      ["ACME-100001"],
    );
    expect(alice).not.toBeNull();
    const user = await new AuthenticationService(ctx.db).toAuthUser(alice!);
    const retriever = new Retriever(ctx.db);
    const [chunks] = await retriever.retrieve(user, "CEO salary finance HR confidential files");
    const context = buildAuthorizedContext(chunks);

    expect(context).not.toContain("480000");
    expect(context.toLowerCase()).not.toContain("hr employee report");
    for (const chunk of chunks) {
      expect(chunk.document_title).not.toContain("Finance Salary");
      expect(chunk.document_title).not.toContain("HR Employee");
    }
  });
});

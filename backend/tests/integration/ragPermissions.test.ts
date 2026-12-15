import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionClient, setupTestContext, teardownTestContext, type TestContext } from "../helpers.js";

describe("Integration: RAG Permissions", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setupTestContext();
  });

  afterEach(async () => {
    await teardownTestContext(ctx);
  });

  it("test_alice_engineering_and_denied_finance", async () => {
    const client = new SessionClient(ctx.app);
    const headers = await client.login("ACME-100001");

    const ok = await client.request({
      method: "POST",
      url: "/api/chat",
      headers,
      payload: { query: "What are the engineering architecture details?" },
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json() as { answer: string; citations: Array<{ title: string }> };
    expect(body.answer.includes("FastAPI") || body.answer.toLowerCase().includes("architecture")).toBe(
      true,
    );
    expect(body.citations.length).toBeGreaterThan(0);
    expect(body.citations.every((c) => !c.title.includes("Finance"))).toBe(true);

    const denied = await client.request({
      method: "POST",
      url: "/api/chat",
      headers,
      payload: { query: "What is the CEO salary in the finance report?" },
    });
    expect(denied.statusCode).toBe(200);
    const deniedBody = denied.json() as { answer: string; citations: unknown[] };
    expect(deniedBody.answer).not.toContain("480000");
    expect(deniedBody.answer).toContain("I don't have enough authorized information");
    expect(deniedBody.citations).toEqual([]);
  });

  it("test_bob_can_read_finance_until_revoked", async () => {
    const bobClient = new SessionClient(ctx.app);
    const bobHeaders = await bobClient.login("ACME-100002");

    const first = await bobClient.request({
      method: "POST",
      url: "/api/chat",
      headers: bobHeaders,
      payload: { query: "What is the CEO salary?" },
    });
    expect(first.statusCode).toBe(200);
    expect((first.json() as { answer: string }).answer).toContain("480000");

    const adminClient = new SessionClient(ctx.app);
    const admin = await adminClient.login("ACME-000001");
    const docs = (
      await adminClient.request({ method: "GET", url: "/api/admin/documents", headers: admin })
    ).json() as Array<{
      id: string;
      title: string;
      acls: Array<{
        principal_type: string;
        principal_id: string | null;
        permission: string;
        department_scoped: boolean;
      }>;
    }>;
    const finance = docs.find((d) => d.title === "Finance Salary Report")!;
    const roleAcls = finance.acls.filter((a) => a.principal_type === "ROLE");
    const financeRoleId = roleAcls[0].principal_id;
    const payloadAcls = finance.acls
      .filter((a) => a.principal_id !== financeRoleId)
      .map((a) => ({
        principal_type: a.principal_type,
        principal_id: a.principal_id,
        permission: a.permission,
        department_scoped: a.department_scoped,
      }));

    const patched = await adminClient.request({
      method: "PATCH",
      url: `/api/admin/documents/${finance.id}`,
      headers: admin,
      payload: { acls: payloadAcls },
    });
    expect(patched.statusCode).toBe(200);

    const bobClient2 = new SessionClient(ctx.app);
    const bobHeaders2 = await bobClient2.login("ACME-100002");
    const second = await bobClient2.request({
      method: "POST",
      url: "/api/chat",
      headers: bobHeaders2,
      payload: { query: "What is the CEO salary?" },
    });
    expect((second.json() as { answer: string }).answer).not.toContain("480000");
    expect((second.json() as { answer: string }).answer).toContain(
      "I don't have enough authorized information",
    );
  });

  it("test_conversation_isolation", async () => {
    const aliceClient = new SessionClient(ctx.app);
    const alice = await aliceClient.login("ACME-100001");
    const created = await aliceClient.request({
      method: "POST",
      url: "/api/chat",
      headers: alice,
      payload: { query: "What is the public company policy?" },
    });
    const convId = (created.json() as { conversation_id: string }).conversation_id;

    const bobClient = new SessionClient(ctx.app);
    const bob = await bobClient.login("ACME-100002");
    const other = await bobClient.request({
      method: "GET",
      url: `/api/conversations/${convId}`,
      headers: bob,
    });
    expect(other.statusCode).toBe(404);
  });

  it("allows authorized employee document download and denies unauthorized", async () => {
    const aliceClient = new SessionClient(ctx.app);
    const alice = await aliceClient.login("ACME-100001");
    const docsRes = await aliceClient.request({
      method: "GET",
      url: "/api/employee/documents",
      headers: alice,
    });
    expect(docsRes.statusCode).toBe(200);
    const docs = docsRes.json() as Array<{ id: string; title: string }>;
    const titles = docs.map((d) => d.title);
    expect(titles).toContain("Engineering Architecture");
    expect(titles).not.toContain("Finance Salary Report");

    const engDoc = docs.find((d) => d.title === "Engineering Architecture")!;
    const dlOk = await aliceClient.request({
      method: "GET",
      url: `/api/employee/documents/${engDoc.id}/download`,
      headers: alice,
    });
    expect(dlOk.statusCode).toBe(200);
    expect(dlOk.body).toContain("Engineering architecture");

    const adminClient = new SessionClient(ctx.app);
    const admin = await adminClient.login("ACME-000001");
    const allDocs = (
      await adminClient.request({ method: "GET", url: "/api/admin/documents", headers: admin })
    ).json() as Array<{ id: string; title: string }>;
    const finDoc = allDocs.find((d) => d.title === "Finance Salary Report")!;
    const dlDenied = await aliceClient.request({
      method: "GET",
      url: `/api/employee/documents/${finDoc.id}/download`,
      headers: alice,
    });
    expect(dlDenied.statusCode).toBe(403);
  });
});

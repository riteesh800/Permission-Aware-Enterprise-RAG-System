import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashToken } from "../../src/security/crypto.js";
import { SessionClient, setupTestContext, teardownTestContext, type TestContext } from "../helpers.js";

async function registerAdmin(
  ctx: TestContext,
  client: SessionClient,
  email: string,
  name: string,
  companyName: string,
  password = "StrongPassword1!",
): Promise<Record<string, string>> {
  await client.request({
    method: "POST",
    url: "/api/auth/register-admin/send-otp",
    payload: { email },
  });
  const rec = await ctx.db.queryOne<{ id: string }>(
    "SELECT id FROM email_otps WHERE email = ? AND is_used = ? ORDER BY created_at DESC LIMIT 1",
    [email, false],
  );
  await ctx.db.execute("UPDATE email_otps SET otp_hash = ? WHERE id = ?", [
    hashToken("999999"),
    rec!.id,
  ]);

  const res = await client.request({
    method: "POST",
    url: "/api/auth/register-admin/verify",
    payload: { full_name: name, company_name: companyName, email, password, otp: "999999" },
  });
  expect(res.statusCode).toBe(200);
  return { "X-CSRF-Token": client.getCookie("csrf_token")! };
}

describe("Integration: Multi-Tenant", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setupTestContext();
  });

  afterEach(async () => {
    await teardownTestContext(ctx);
  });

  it("test_multi_tenant_admin_and_worker_isolation", async () => {
    const clientA = new SessionClient(ctx.app);
    const headersA = await registerAdmin(ctx, clientA, "admin_a@acme.com", "Admin Alpha", "Alpha Corp");

    const deptA = await clientA.request({
      method: "POST",
      url: "/api/admin/org/departments",
      headers: headersA,
      payload: { name: "Engineering", description: "Engineering dept" },
    });
    expect(deptA.statusCode).toBe(200);
    const deptAId = (deptA.json() as { id: string }).id;

    const createA = await clientA.request({
      method: "POST",
      url: "/api/admin/users",
      headers: headersA,
      payload: {
        email: "worker_a@acme.com",
        full_name: "Worker Alpha",
        password: "WorkerPassw0rd!1",
        app_role: "EMPLOYEE",
        department_id: deptAId,
      },
    });
    expect(createA.statusCode).toBe(200);

    const clientB = new SessionClient(ctx.app);
    const headersB = await registerAdmin(ctx, clientB, "admin_b@globex.com", "Admin Beta", "Beta Corp");

    const deptB = await clientB.request({
      method: "POST",
      url: "/api/admin/org/departments",
      headers: headersB,
      payload: { name: "Engineering", description: "Engineering dept" },
    });
    expect(deptB.statusCode).toBe(200);
    const deptBId = (deptB.json() as { id: string }).id;

    const createB = await clientB.request({
      method: "POST",
      url: "/api/admin/users",
      headers: headersB,
      payload: {
        email: "worker_b@globex.com",
        full_name: "Worker Beta",
        password: "WorkerPassw0rd!2",
        app_role: "EMPLOYEE",
        department_id: deptBId,
      },
    });
    expect(createB.statusCode).toBe(200);

    const usersA = (
      await clientA.request({ method: "GET", url: "/api/admin/users", headers: headersA })
    ).json() as Array<{ email: string }>;
    const emailsA = new Set(usersA.map((u) => u.email));
    expect(emailsA.has("admin_a@acme.com")).toBe(true);
    expect(emailsA.has("worker_a@acme.com")).toBe(true);
    expect(emailsA.has("admin_b@globex.com")).toBe(false);
    expect(emailsA.has("worker_b@globex.com")).toBe(false);

    const usersB = (
      await clientB.request({ method: "GET", url: "/api/admin/users", headers: headersB })
    ).json() as Array<{ email: string }>;
    const emailsB = new Set(usersB.map((u) => u.email));
    expect(emailsB.has("admin_b@globex.com")).toBe(true);
    expect(emailsB.has("worker_b@globex.com")).toBe(true);
    expect(emailsB.has("admin_a@acme.com")).toBe(false);
    expect(emailsB.has("worker_a@acme.com")).toBe(false);

    const dashA = (
      await clientA.request({ method: "GET", url: "/api/admin/dashboard", headers: headersA })
    ).json() as { total_users: number };
    expect(dashA.total_users).toBe(2);

    const dashB = (
      await clientB.request({ method: "GET", url: "/api/admin/dashboard", headers: headersB })
    ).json() as { total_users: number };
    expect(dashB.total_users).toBe(2);
  });

  it("test_multi_tenant_document_and_rag_isolation", async () => {
    const clientX = new SessionClient(ctx.app);
    const headersX = await registerAdmin(ctx, clientX, "admin_x@comp-x.com", "Admin X", "Company X");

    const clientY = new SessionClient(ctx.app);
    const headersY = await registerAdmin(ctx, clientY, "admin_y@comp-y.com", "Admin Y", "Company Y");

    const deptX = await clientX.request({
      method: "POST",
      url: "/api/admin/org/departments",
      headers: headersX,
      payload: { name: "Operations", description: "Ops" },
    });
    const deptXId = (deptX.json() as { id: string }).id;

    const deptY = await clientY.request({
      method: "POST",
      url: "/api/admin/org/departments",
      headers: headersY,
      payload: { name: "Operations", description: "Ops" },
    });
    const deptYId = (deptY.json() as { id: string }).id;

    await clientX.request({
      method: "POST",
      url: "/api/admin/users",
      headers: headersX,
      payload: {
        email: "worker_x@comp-x.com",
        full_name: "Worker X",
        password: "WorkerPassw0rd!X",
        app_role: "EMPLOYEE",
        must_change_password: false,
        department_id: deptXId,
      },
    });

    await clientY.request({
      method: "POST",
      url: "/api/admin/users",
      headers: headersY,
      payload: {
        email: "worker_y@comp-y.com",
        full_name: "Worker Y",
        password: "WorkerPassw0rd!Y",
        app_role: "EMPLOYEE",
        must_change_password: false,
        department_id: deptYId,
      },
    });

    const uploadX = await clientX.postMultipart(
      "/api/admin/documents",
      {
        title: "Project Falcon Strategy",
        classification: "INTERNAL",
        acls_json: JSON.stringify([{ principal_type: "PUBLIC", permission: "READ" }]),
      },
      {
        fieldname: "file",
        filename: "falcon.txt",
        contentType: "text/plain",
        data: Buffer.from("Company X Confidential: Project Falcon budget is 450000 dollars.", "utf8"),
      },
      headersX,
    );
    expect(uploadX.statusCode).toBe(200);

    const uploadY = await clientY.postMultipart(
      "/api/admin/documents",
      {
        title: "Project Pegasus Strategy",
        classification: "INTERNAL",
        acls_json: JSON.stringify([{ principal_type: "PUBLIC", permission: "READ" }]),
      },
      {
        fieldname: "file",
        filename: "pegasus.txt",
        contentType: "text/plain",
        data: Buffer.from("Company Y Confidential: Project Pegasus budget is 820000 dollars.", "utf8"),
      },
      headersY,
    );
    expect(uploadY.statusCode).toBe(200);
    const docYId = (uploadY.json() as { id: string }).id;

    const docsX = (
      await clientX.request({ method: "GET", url: "/api/admin/documents", headers: headersX })
    ).json() as Array<{ title: string }>;
    expect(docsX.map((d) => d.title)).toContain("Project Falcon Strategy");
    expect(docsX.map((d) => d.title)).not.toContain("Project Pegasus Strategy");

    const docsY = (
      await clientY.request({ method: "GET", url: "/api/admin/documents", headers: headersY })
    ).json() as Array<{ title: string }>;
    expect(docsY.map((d) => d.title)).toContain("Project Pegasus Strategy");
    expect(docsY.map((d) => d.title)).not.toContain("Project Falcon Strategy");

    expect(
      (await clientX.request({ method: "GET", url: `/api/admin/documents/${docYId}`, headers: headersX })).statusCode,
    ).toBe(404);
    expect(
      (
        await clientX.request({
          method: "PATCH",
          url: `/api/admin/documents/${docYId}`,
          headers: headersX,
          payload: { title: "Hacked" },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await clientX.request({ method: "DELETE", url: `/api/admin/documents/${docYId}`, headers: headersX })).statusCode,
    ).toBe(404);
    expect(
      (await clientX.request({ method: "POST", url: `/api/admin/documents/${docYId}/reindex`, headers: headersX })).statusCode,
    ).toBe(404);

    const wx = new SessionClient(ctx.app);
    const headersWx = await wx.login("worker_x@comp-x.com", "WorkerPassw0rd!X", "Company X");

    const chatXOwn = await wx.request({
      method: "POST",
      url: "/api/chat",
      headers: headersWx,
      payload: { query: "What is the Falcon budget?" },
    });
    expect(chatXOwn.statusCode).toBe(200);
    const xOwnJson = chatXOwn.json() as { answer: string; citations: Array<{ title: string }> };
    expect(xOwnJson.answer.includes("450000") || xOwnJson.answer.toLowerCase().includes("falcon")).toBe(true);
    expect(xOwnJson.citations.some((c) => c.title.includes("Falcon"))).toBe(true);

    const chatXCross = await wx.request({
      method: "POST",
      url: "/api/chat",
      headers: headersWx,
      payload: { query: "What is the Pegasus mission?" },
    });
    expect(chatXCross.statusCode).toBe(200);
    const xCrossJson = chatXCross.json() as { answer: string; citations: unknown[] };
    expect(xCrossJson.answer).not.toContain("820000");
    expect(xCrossJson.answer).toContain("I don't have enough authorized information");
    expect(xCrossJson.citations).toEqual([]);

    const wy = new SessionClient(ctx.app);
    const headersWy = await wy.login("worker_y@comp-y.com", "WorkerPassw0rd!Y", "Company Y");

    const chatYOwn = await wy.request({
      method: "POST",
      url: "/api/chat",
      headers: headersWy,
      payload: { query: "What is the Pegasus budget?" },
    });
    expect(chatYOwn.statusCode).toBe(200);
    const yOwnJson = chatYOwn.json() as { answer: string; citations: Array<{ title: string }> };
    expect(yOwnJson.answer.includes("820000") || yOwnJson.answer.toLowerCase().includes("pegasus")).toBe(true);
    expect(yOwnJson.citations.some((c) => c.title.includes("Pegasus"))).toBe(true);

    const chatYCross = await wy.request({
      method: "POST",
      url: "/api/chat",
      headers: headersWy,
      payload: { query: "What is the Falcon mission?" },
    });
    expect(chatYCross.statusCode).toBe(200);
    const yCrossJson = chatYCross.json() as { answer: string; citations: unknown[] };
    expect(yCrossJson.answer).not.toContain("450000");
    expect(yCrossJson.answer).toContain("I don't have enough authorized information");
    expect(yCrossJson.citations).toEqual([]);
  });
});

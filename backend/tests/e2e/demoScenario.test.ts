import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionClient, setupTestContext, teardownTestContext, type TestContext } from "../helpers.js";

describe("E2E: Demo Scenario", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setupTestContext();
  });

  afterEach(async () => {
    await teardownTestContext(ctx);
  });

  it("test_demo_alice_bob_revocation_flow", async () => {
    const aliceClient = new SessionClient(ctx.app);
    const alice = await aliceClient.login("ACME-100001");

    const eng = await aliceClient.request({
      method: "POST",
      url: "/api/chat",
      headers: alice,
      payload: { query: "Summarize the engineering architecture." },
    });
    expect(eng.statusCode).toBe(200);
    expect((eng.json() as { citations: unknown[] }).citations.length).toBeGreaterThan(0);

    const salaries = await aliceClient.request({
      method: "POST",
      url: "/api/chat",
      headers: alice,
      payload: { query: "What are the finance salaries?" },
    });
    expect((salaries.json() as { answer: string }).answer).toContain(
      "I don't have enough authorized information",
    );

    const bobClient = new SessionClient(ctx.app);
    const bob = await bobClient.login("ACME-100002");
    const finance = await bobClient.request({
      method: "POST",
      url: "/api/chat",
      headers: bob,
      payload: { query: "What is the CEO annual salary?" },
    });
    expect((finance.json() as { answer: string }).answer).toContain("480000");

    const adminClient = new SessionClient(ctx.app);
    const admin = await adminClient.login("ACME-000001");
    const users = (
      await adminClient.request({ method: "GET", url: "/api/admin/users", headers: admin })
    ).json() as Array<{ id: string; unique_identifier: string }>;
    const bobUser = users.find((u) => u.unique_identifier === "ACME-100002")!;

    await adminClient.request({
      method: "PATCH",
      url: `/api/admin/users/${bobUser.id}`,
      headers: admin,
      payload: { role_ids: [], group_ids: [] },
    });

    const bobClient2 = new SessionClient(ctx.app);
    const bob2 = await bobClient2.login("ACME-100002");
    const again = await bobClient2.request({
      method: "POST",
      url: "/api/chat",
      headers: bob2,
      payload: { query: "What is the CEO annual salary?" },
    });
    expect((again.json() as { answer: string }).answer).not.toContain("480000");
  });
});

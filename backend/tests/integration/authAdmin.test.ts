import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashToken } from "../../src/security/crypto.js";
import { SessionClient, setupTestContext, teardownTestContext, type TestContext } from "../helpers.js";

describe("Integration: Auth & Admin", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setupTestContext();
  });

  afterEach(async () => {
    await teardownTestContext(ctx);
  });

  it("test_admin_and_user_login", async () => {
    const client = new SessionClient(ctx.app);
    const admin = await client.request({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "ACME-000001", password: "DevPassw0rd!x" },
    });
    expect(admin.statusCode).toBe(200);
    const adminJson = admin.json() as { user: Record<string, unknown> };
    expect(adminJson.user.app_role).toBe("ADMIN");
    expect("password_hash" in adminJson.user).toBe(false);

    const headers = { "X-CSRF-Token": client.getCookie("csrf_token")! };
    const me = await client.request({ method: "GET", url: "/api/auth/me", headers });
    expect(me.statusCode).toBe(200);
    expect((me.json() as { full_name: string }).full_name).toBe("Admin User");

    await client.request({ method: "POST", url: "/api/auth/logout", headers });

    const aliceHeaders = await client.login("alice@acme.local");
    const aliceMe = await client.request({
      method: "GET",
      url: "/api/auth/me",
      headers: aliceHeaders,
    });
    expect((aliceMe.json() as { unique_identifier: string }).unique_identifier).toBe("ACME-100001");
  });

  it("test_login_does_not_reveal_which_field", async () => {
    const client = new SessionClient(ctx.app);
    const missing = await client.request({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "nobody", password: "DevPassw0rd!x" },
    });
    const wrong = await client.request({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: "ACME-100001", password: "definitely-wrong-pass" },
    });
    expect(missing.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect((missing.json() as { error: string }).error).toBe(
      (wrong.json() as { error: string }).error,
    );
  });

  it("test_admin_can_create_and_disable_user", async () => {
    const client = new SessionClient(ctx.app);
    const headers = await client.login("ACME-000001");
    const org = (
      await client.request({ method: "GET", url: "/api/admin/org", headers })
    ).json() as { departments: Array<{ id: string }> };
    const deptId = org.departments[0].id;

    const created = await client.request({
      method: "POST",
      url: "/api/admin/users",
      headers,
      payload: {
        email: "erin@example.com",
        full_name: "Erin New",
        password: "TempPassw0rd!x",
        app_role: "EMPLOYEE",
        department_id: deptId,
      },
    });
    expect(created.statusCode).toBe(200);
    const createdBody = created.json() as { id: string; unique_identifier: string };
    expect(createdBody.unique_identifier.startsWith("ACME-")).toBe(true);

    const disabled = await client.request({
      method: "PATCH",
      url: `/api/admin/users/${createdBody.id}`,
      headers,
      payload: { is_active: false },
    });
    expect(disabled.statusCode).toBe(200);
    expect((disabled.json() as { is_active: boolean }).is_active).toBe(false);
  });

  it("test_admin_registration_with_otp_flow", async () => {
    const client = new SessionClient(ctx.app);
    const email = "newadmin@gmail.com";

    const sendRes = await client.request({
      method: "POST",
      url: "/api/auth/register-admin/send-otp",
      payload: { email },
    });
    expect(sendRes.statusCode).toBe(200);
    expect((sendRes.json() as { ok: boolean }).ok).toBe(true);

    const otpRecord = await ctx.db.queryOne<{ id: string }>(
      "SELECT id FROM email_otps WHERE email = ? AND is_used = ?",
      [email, false],
    );
    expect(otpRecord).not.toBeNull();

    const shortPw = await client.request({
      method: "POST",
      url: "/api/auth/register-admin/verify",
      payload: {
        full_name: "New Admin",
        company_name: "New Corp",
        email,
        password: "Short1!",
        otp: "123456",
      },
    });
    expect(shortPw.statusCode).toBe(400);

    const wrongOtp = await client.request({
      method: "POST",
      url: "/api/auth/register-admin/verify",
      payload: {
        full_name: "New Admin",
        company_name: "New Corp",
        email,
        password: "StrongPassword1!",
        otp: "000000",
      },
    });
    expect(wrongOtp.statusCode).toBe(400);

    await ctx.db.execute("UPDATE email_otps SET otp_hash = ? WHERE id = ?", [
      hashToken("654321"),
      otpRecord!.id,
    ]);

    const verifyRes = await client.request({
      method: "POST",
      url: "/api/auth/register-admin/verify",
      payload: {
        full_name: "New Admin",
        company_name: "New Corp",
        email,
        password: "StrongPassword1!",
        otp: "654321",
      },
    });
    expect(verifyRes.statusCode).toBe(200);
    const userData = (verifyRes.json() as { user: Record<string, unknown> }).user;
    expect(userData.email).toBe(email);
    expect(userData.app_role).toBe("ADMIN");
    expect(String(userData.unique_identifier).startsWith("ACME-ADMIN-")).toBe(true);

    const headers = { "X-CSRF-Token": client.getCookie("csrf_token")! };
    const me = await client.request({ method: "GET", url: "/api/auth/me", headers });
    expect(me.statusCode).toBe(200);
    expect((me.json() as { email: string }).email).toBe(email);
    expect((me.json() as { app_role: string }).app_role).toBe("ADMIN");
  });

  it("supports admin forgot password OTP flow and self-delete tenant wipe", async () => {
    const client = new SessionClient(ctx.app);
    const adminHeaders = await client.login("ACME-000001");

    // Forgot password OTP flow
    const sendForgot = await client.request({
      method: "POST",
      url: "/api/auth/forgot-password/send-otp",
      payload: { email: "admin@acme.local" },
    });
    expect(sendForgot.statusCode).toBe(200);

    const otpRec = await ctx.db.queryOne<{ id: string }>(
      "SELECT id FROM email_otps WHERE email = ? AND purpose = 'password_reset' AND is_used = ?",
      ["admin@acme.local", false],
    );
    await ctx.db.execute("UPDATE email_otps SET otp_hash = ? WHERE id = ?", [
      hashToken("777888"),
      otpRec!.id,
    ]);

    const verifyForgot = await client.request({
      method: "POST",
      url: "/api/auth/forgot-password/verify-otp",
      payload: { email: "admin@acme.local", otp: "777888" },
    });
    expect(verifyForgot.statusCode).toBe(200);

    const resetRes = await client.request({
      method: "POST",
      url: "/api/auth/forgot-password/reset",
      payload: { email: "admin@acme.local", otp: "777888", new_password: "NewAdminPass99" },
    });
    expect(resetRes.statusCode).toBe(200);

    const reLogin = await client.login("admin@acme.local", "NewAdminPass99");
    const meRes = await client.request({ method: "GET", url: "/api/auth/me", headers: reLogin });
    const adminId = (meRes.json() as { id: string }).id;

    // Verify delete with password and delete tenant
    const verifyDel = await client.request({
      method: "POST",
      url: `/api/admin/users/${adminId}/verify-delete`,
      headers: reLogin,
      payload: { password: "NewAdminPass99" },
    });
    expect(verifyDel.statusCode).toBe(200);
    const delToken = (verifyDel.json() as { token: string }).token;

    const delRes = await client.request({
      method: "DELETE",
      url: `/api/admin/users/${adminId}`,
      headers: reLogin,
      payload: { token: delToken },
    });
    expect(delRes.statusCode).toBe(200);

    const remainingUsers = await ctx.db.queryAll("SELECT id FROM users");
    expect(remainingUsers.length).toBe(0);
    void adminHeaders;
  });
});

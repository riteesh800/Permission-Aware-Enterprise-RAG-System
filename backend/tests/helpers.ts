import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import { clearSettingsCache } from "../src/config.js";
import { type DatabaseClient, dropAllTables, initDb, resetDb } from "../src/database.js";
import { limiter } from "../src/security/ratelimit.js";
import { loginThrottle } from "../src/security/throttle.js";
import { seed } from "../src/seed.js";

export interface TestContext {
  tmpDir: string;
  db: DatabaseClient;
  app: FastifyInstance;
}

export async function setupTestContext(): Promise<TestContext> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-node-test-"));
  const dbPath = path.join(tmpDir, "test.db").replace(/\\/g, "/");
  process.env.DATABASE_URL = `sqlite:///${dbPath}`;
  process.env.JWT_SECRET = "test-jwt-secret-must-be-32-chars-min";
  process.env.SESSION_SECRET = "test-session-secret-must-be-32-ch";
  process.env.EMBEDDING_PROVIDER = "hash";
  process.env.LLM_PROVIDER = "extractive";
  process.env.RERANKER_PROVIDER = "none";
  process.env.STORAGE_PATH = path.join(tmpDir, "uploads");
  process.env.ENVIRONMENT = "test";
  process.env.COOKIE_SECURE = "false";
  process.env.CORS_ORIGINS = "http://testserver";
  process.env.SMTP_USER = "";
  process.env.SMTP_PASSWORD = "";

  clearSettingsCache();
  limiter.clear();
  loginThrottle.clear();

  const db = await resetDb();
  await dropAllTables(db);
  await initDb(db);
  await seed(db);
  const app = await createApp(db);

  return { tmpDir, db, app };
}

export async function teardownTestContext(ctx: TestContext): Promise<void> {
  await ctx.app.close();
  await ctx.db.close();
  fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
}

export class SessionClient {
  private cookies = new Map<string, string>();

  constructor(private readonly app: FastifyInstance) {}

  getCookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  private captureCookies(res: { cookies: Array<{ name: string; value: string; maxAge?: number }> }): void {
    for (const c of res.cookies) {
      if (c.maxAge === 0 || c.value === "") {
        this.cookies.delete(c.name);
      } else {
        this.cookies.set(c.name, c.value);
      }
    }
  }

  private cookieHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  async request(opts: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    url: string;
    payload?: unknown;
    headers?: Record<string, string>;
  }) {
    const reqHeaders: Record<string, string> = { ...(opts.headers ?? {}) };
    const ck = this.cookieHeader();
    if (ck) reqHeaders.cookie = ck;

    const res = await this.app.inject({
      method: opts.method,
      url: opts.url,
      payload: opts.payload as string | Buffer | Record<string, unknown> | undefined,
      headers: reqHeaders,
    });
    this.captureCookies(res);
    return res;
  }

  async postMultipart(
    url: string,
    fields: Record<string, string>,
    file: { fieldname: string; filename: string; contentType: string; data: Buffer },
    headers: Record<string, string> = {},
  ) {
    const boundary = `----vitestBoundary${Date.now()}`;
    const chunks: Buffer[] = [];
    for (const [k, v] of Object.entries(fields)) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
          "utf8",
        ),
      );
    }
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldname}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
        "utf8",
      ),
    );
    chunks.push(file.data);
    chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));

    const body = Buffer.concat(chunks);
    const reqHeaders: Record<string, string> = {
      ...headers,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    };
    const ck = this.cookieHeader();
    if (ck) reqHeaders.cookie = ck;

    const res = await this.app.inject({
      method: "POST",
      url,
      payload: body,
      headers: reqHeaders,
    });
    this.captureCookies(res);
    return res;
  }

  async login(
    identifier: string,
    password = "DevPassw0rd!x",
    companyName?: string | null,
  ): Promise<Record<string, string>> {
    const payload: Record<string, unknown> = { identifier, password };
    if (companyName !== undefined && companyName !== null) {
      payload.company_name = companyName;
    } else if (!identifier.toUpperCase().startsWith("ACME-0000")) {
      payload.company_name = "ACME Corp";
    }
    const res = await this.request({ method: "POST", url: "/api/auth/login", payload });
    if (res.statusCode !== 200) {
      throw new Error(`Login failed (${res.statusCode}): ${res.body}`);
    }
    const csrf = this.getCookie("csrf_token");
    if (!csrf) throw new Error("Missing csrf_token cookie");
    return { "X-CSRF-Token": csrf };
  }
}

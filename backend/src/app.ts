import crypto from "node:crypto";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { registerAdminAuditRoutes } from "./api/adminAudit.js";
import { registerAdminDocumentsRoutes } from "./api/adminDocuments.js";
import { registerAdminUsersRoutes } from "./api/adminUsers.js";
import { registerAuthRoutes } from "./api/auth.js";
import { registerChatRoutes } from "./api/chat.js";
import { registerEmployeeRoutes } from "./api/employee.js";
import { getSettings } from "./config.js";
import { type DatabaseClient, ensurePgvector, getDb, initDb } from "./database.js";
import { HttpError } from "./errors.js";
import { getLogger } from "./observability.js";

const logger = getLogger("permission_rag");

export async function createApp(dbClient?: DatabaseClient): Promise<FastifyInstance> {
  const settings = getSettings();
  const db = dbClient ?? getDb();

  await initDb(db);
  await ensurePgvector(db);

  const app = Fastify({
    logger: false,
    trustProxy: true,
  });

  // Allow empty body even when Content-Type: application/json (matching FastAPI/Starlette behavior)
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    const str = typeof body === "string" ? body : body.toString("utf8");
    if (!str || !str.trim()) {
      done(null, null);
      return;
    }
    try {
      done(null, JSON.parse(str));
    } catch (err) {
      done(new HttpError(400, "Unable to process request"), undefined);
    }
  });

  await app.register(cookie);
  await app.register(cors, {
    origin: settings.corsOriginList,
    credentials: true,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-CSRF-Token", "X-Request-ID", "Authorization"],
  });
  await app.register(multipart, {
    limits: {
      fileSize: (settings.maxUploadMb + 1) * 1024 * 1024,
    },
  });

  const startTimes = new WeakMap<object, number>();
  const requestIds = new WeakMap<object, string>();

  app.addHook("onRequest", async (request) => {
    const rawId = request.headers["x-request-id"];
    const reqId = (Array.isArray(rawId) ? rawId[0] : rawId) || crypto.randomUUID();
    requestIds.set(request, reqId);
    startTimes.set(request, performance.now());
  });

  app.addHook("onSend", async (request, reply) => {
    const reqId = requestIds.get(request) || crypto.randomUUID();
    reply.header("X-Request-ID", reqId);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  });

  app.addHook("onResponse", async (request, reply) => {
    const reqId = requestIds.get(request) || "-";
    const started = startTimes.get(request) ?? performance.now();
    const durationMs = Math.round(performance.now() - started);
    logger.info(
      {
        request_id: reqId,
        route: request.url.split("?")[0],
        method: request.method,
        status: reply.statusCode,
        duration_ms: durationMs,
      },
      "request",
    );
  });

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof HttpError) {
      logger.error({ status_code: err.statusCode, detail: err.detail }, "http_exception");
      return reply.status(err.statusCode).send({ error: err.detail });
    }
    if (err instanceof ZodError) {
      return reply
        .status(400)
        .send({ error: "Unable to process request", details: err.issues });
    }
    const fastifyErr = err as { code?: string; statusCode?: number; message?: string };
    if (fastifyErr?.code === "FST_REQ_FILE_TOO_LARGE") {
      return reply.status(400).send({ error: "Invalid file size" });
    }
    if (fastifyErr?.statusCode && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
      return reply.status(fastifyErr.statusCode).send({ error: "Unable to process request" });
    }
    const reqId = requestIds.get(request) || "-";
    logger.error({ request_id: reqId, err: String(err) }, "unhandled_error");
    if (settings.debug) {
      console.error(err);
    }
    return reply.status(500).send({ error: "Unable to process request" });
  });

  app.get("/api/health", async () => ({ status: "ok" }));

  registerAuthRoutes(app, db);
  registerAdminUsersRoutes(app, db);
  registerAdminDocumentsRoutes(app, db);
  registerAdminAuditRoutes(app, db);
  registerChatRoutes(app, db);
  registerEmployeeRoutes(app, db);

  return app;
}

import type { FastifyInstance } from "fastify";
import { AuditService } from "../audit/service.js";
import { requireCsrf } from "../auth/service.js";
import { ChatService } from "../chat/service.js";
import { getSettings } from "../config.js";
import type { DatabaseClient } from "../database.js";
import { getActiveUser } from "../deps.js";
import { ChatRequestSchema } from "../schemas.js";
import { rateLimitChat } from "../security/ratelimit.js";
import { formatIsoUtc } from "../utils/dates.js";

export function registerChatRoutes(app: FastifyInstance, db: DatabaseClient): void {
  app.post("/api/chat", async (request) => {
    const user = await getActiveUser(db, request);
    requireCsrf(request);
    rateLimitChat(user.id);
    const payload = ChatRequestSchema.parse(request.body);

    const result = await new ChatService(db).ask(user, payload.query, payload.conversation_id);
    const reqId = (request.headers["x-request-id"] as string | undefined) || "chat";
    await new AuditService(db).record({
      actorUserId: user.id,
      tenantId: user.tenant_id,
      action: "chat",
      requestId: reqId,
      status: "SUCCESS",
      query: payload.query,
      resultCount: result.result_count,
      deniedResultCount: result.denied_result_count,
      ip: request.ip ?? null,
      secret: getSettings().sessionSecret,
    });

    return {
      conversation_id: result.conversation_id,
      answer: result.answer,
      citations: result.citations,
    };
  });

  app.get("/api/conversations", async (request) => {
    const user = await getActiveUser(db, request);
    const items = await new ChatService(db).listConversations(user.id);
    return items.map((c) => ({
      id: c.id,
      title: c.title,
      updated_at: formatIsoUtc(c.updated_at),
    }));
  });

  app.get<{ Params: { conversation_id: string } }>(
    "/api/conversations/:conversation_id",
    async (request) => {
      const user = await getActiveUser(db, request);
      const { conversation, messages } = await new ChatService(db).getConversation(
        user.id,
        request.params.conversation_id,
      );
      return {
        id: conversation.id,
        title: conversation.title,
        messages: messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          citations: m.citations_json ? JSON.parse(m.citations_json) : [],
        })),
      };
    },
  );
}

import crypto from "node:crypto";
import type { AuthUser, UserRow } from "../auth/service.js";
import type { Settings } from "../config.js";
import { getSettings } from "../config.js";
import type { DatabaseClient, DbRow } from "../database.js";
import { HttpError } from "../errors.js";
import { INSUFFICIENT, type LLMProvider, SYSTEM_PROMPT, buildLlmProvider } from "../llm/provider.js";
import {
  type CitationItem,
  buildAuthorizedContext,
  citationsFrom,
  relevantAuthorizedChunks,
} from "../retrieval/context.js";
import { type AuthorizedChunk, Retriever } from "../retrieval/retriever.js";
import { toBool } from "../utils/dates.js";

export interface ConversationRow extends DbRow {
  id: string;
  user_id: string;
  title: string;
  created_at: string | Date;
  updated_at: string | Date;
}

export interface MessageRow extends DbRow {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  citations_json: string | null;
  created_at: string | Date;
}

export class ChatService {
  private readonly settings: Settings;
  private readonly retriever: Retriever;
  private readonly llm: LLMProvider;

  constructor(
    private readonly db: DatabaseClient,
    settings?: Settings,
    retriever?: Retriever,
    llm?: LLMProvider,
  ) {
    this.settings = settings ?? getSettings();
    this.retriever = retriever ?? new Retriever(db, this.settings);
    this.llm = llm ?? buildLlmProvider(this.settings);
  }

  async ask(
    user: AuthUser,
    query: string,
    conversationId: string | null | undefined,
  ): Promise<{
    conversation_id: string;
    answer: string;
    citations: CitationItem[];
    result_count: number;
    denied_result_count: number;
  }> {
    const dbUser = await this.db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [user.id]);
    if (!dbUser || !toBool(dbUser.is_active)) {
      throw new HttpError(401, "Unauthorized");
    }
    if (toBool(dbUser.must_change_password)) {
      throw new HttpError(403, "Password change required");
    }

    const conversation = await this.getOrCreateConversation(user.id, conversationId);
    const existingMessages = await this.db.queryAll<MessageRow>(
      "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC",
      [conversation.id],
    );
    const history = existingMessages.slice(-8).map((m) => ({ role: m.role, content: m.content }));

    let searchQuery = query;
    const lowerQuery = query.toLowerCase();
    const rawWords = lowerQuery.split(/\s+/);
    if (["my", "i", "me", "mine", "myself"].some((w) => rawWords.includes(w))) {
      searchQuery = `${query} ${user.full_name}`;
    }

    let [chunks, denied] = await this.retriever.retrieve(user, searchQuery);
    chunks = relevantAuthorizedChunks(query, chunks);

    const refreshedUser = await this.db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [
      user.id,
    ]);
    if (!refreshedUser || !toBool(refreshedUser.is_active)) {
      throw new HttpError(401, "Unauthorized");
    }

    const askingAboutSelf =
      rawWords.some((word) => {
        const stripped = word.replace(/^[?,.!]+|[?,.!]+$/g, "");
        return ["my", "i", "me", "mine", "myself"].includes(stripped);
      }) || lowerQuery.includes("who am i");

    if (askingAboutSelf) {
      const rolesStr = user.role_names.length > 0 ? user.role_names.join(", ") : "Employee";
      const profileChunk: AuthorizedChunk = {
        chunk_id: "user-profile-001",
        document_id: "user-profile",
        document_title: "Employee Account Details",
        content: `Employee Name: ${user.full_name}\nEmail: ${user.email}\nRole: ${rolesStr}\nCompany: ${user.company_name || "N/A"}`,
        score: 1.0,
        page_number: 1,
        section_title: "Profile",
        source_location: null,
      };
      chunks.unshift(profileChunk);
    }

    const context = buildAuthorizedContext(chunks, this.settings);
    let answer: string;
    let citations: CitationItem[];
    if (!context) {
      answer = INSUFFICIENT;
      citations = [];
    } else {
      const personalizedPrompt =
        `${SYSTEM_PROMPT}\n\n` +
        `IMPORTANT: The current user asking this question is ${user.full_name} (${user.email}). ` +
        "If they ask about themselves (using 'I', 'me', 'my'), use their name to find relevant information in the context.";
      answer = await this.llm.generate(personalizedPrompt, context, query, history);
      citations = citationsFrom(chunks);
      if (!answer.trim()) {
        answer = INSUFFICIENT;
        citations = [];
      }
    }

    const nowUser = this.db.formatDateParam(new Date());
    const nowAssistant = this.db.formatDateParam(new Date(Date.now() + 1));

    await this.db.execute(
      `INSERT INTO messages (id, conversation_id, role, content, citations_json, created_at)
       VALUES (?, ?, 'user', ?, NULL, ?)`,
      [crypto.randomUUID(), conversation.id, query, nowUser],
    );
    await this.db.execute(
      `INSERT INTO messages (id, conversation_id, role, content, citations_json, created_at)
       VALUES (?, ?, 'assistant', ?, ?, ?)`,
      [crypto.randomUUID(), conversation.id, answer, JSON.stringify(citations), nowAssistant],
    );

    if (conversation.title === "Conversation") {
      await this.db.execute("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?", [
        query.slice(0, 80),
        nowAssistant,
        conversation.id,
      ]);
    } else {
      await this.db.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", [
        nowAssistant,
        conversation.id,
      ]);
    }

    return {
      conversation_id: conversation.id,
      answer,
      citations,
      result_count: chunks.length,
      denied_result_count: denied,
    };
  }

  async listConversations(userId: string): Promise<ConversationRow[]> {
    return this.db.queryAll<ConversationRow>(
      "SELECT * FROM conversations WHERE user_id = ? ORDER BY updated_at DESC",
      [userId],
    );
  }

  async getConversation(
    userId: string,
    conversationId: string,
  ): Promise<{ conversation: ConversationRow; messages: MessageRow[] }> {
    const conv = await this.db.queryOne<ConversationRow>(
      "SELECT * FROM conversations WHERE id = ? AND user_id = ?",
      [conversationId, userId],
    );
    if (!conv) {
      throw new HttpError(404, "Not found");
    }
    const messages = await this.db.queryAll<MessageRow>(
      "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC",
      [conv.id],
    );
    return { conversation: conv, messages };
  }

  private async getOrCreateConversation(
    userId: string,
    conversationId: string | null | undefined,
  ): Promise<ConversationRow> {
    if (conversationId) {
      const conv = await this.db.queryOne<ConversationRow>(
        "SELECT * FROM conversations WHERE id = ?",
        [conversationId],
      );
      if (!conv || conv.user_id !== userId) {
        throw new HttpError(404, "Not found");
      }
      return conv;
    }
    const id = crypto.randomUUID();
    const now = this.db.formatDateParam(new Date());
    await this.db.execute(
      "INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, 'Conversation', ?, ?)",
      [id, userId, now, now],
    );
    const created = await this.db.queryOne<ConversationRow>(
      "SELECT * FROM conversations WHERE id = ?",
      [id],
    );
    if (!created) {
      throw new HttpError(500, "Unable to process request");
    }
    return created;
  }
}

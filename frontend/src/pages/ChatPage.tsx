import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AuthApi, EmployeeApi, api, type Citation } from "../api";
import { useAuth } from "../auth";
import { AdminBadge } from "../components/AdminBadge";
import { SidebarFooter } from "../components/SidebarFooter";

type Message = { role: "user" | "assistant"; content: string; citations?: Citation[] };
type Conversation = { id: string; title: string };
type AuthorizedDoc = { id: string; title: string };

const STARTER_PROMPTS = [
  "Summarize the key policies in my authorized documents",
  "What are the latest project updates I can access?",
  "List important deadlines or action items mentioned",
  "Who are the key team contacts and their responsibilities?",
];

export function ChatPage() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [history, setHistory] = useState<Conversation[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [documents, setDocuments] = useState<AuthorizedDoc[]>([]);
  const [docsOpen, setDocsOpen] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const docsMenuRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const roleLabel = user?.role_names && user.role_names.length > 0 ? user.role_names[0] : "EMPLOYEE";
  const firstName = (user?.full_name || "there").trim().split(/\s+/)[0];

  async function loadData() {
    try {
      const items = await api<Conversation[]>("/api/conversations");
      setHistory(items);
      const docs = await EmployeeApi.getDocuments();
      setDocuments(docs as AuthorizedDoc[]);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadData();
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [query]);

  useEffect(() => {
    if (!docsOpen) return;
    function handleOutside(event: MouseEvent) {
      if (docsMenuRef.current && !docsMenuRef.current.contains(event.target as Node)) {
        setDocsOpen(false);
      }
    }
    function handleKey(event: KeyboardEvent | globalThis.KeyboardEvent) {
      if (event.key === "Escape") setDocsOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [docsOpen]);

  async function logout() {
    try {
      await AuthApi.logout();
    } catch {
      // Clear local session even if server logout fails
    } finally {
      setUser(null);
      navigate("/login");
    }
  }

  async function submitQuery() {
    if (!query.trim() || busy) return;
    const text = query.trim();
    const prevMessages = messages;
    setQuery("");
    setBusy(true);
    setError(null);
    setMessages((current) => [...current, { role: "user", content: text }]);
    try {
      const result = await api<{ conversation_id: string; answer: string; citations: Citation[] }>("/api/chat", {
        method: "POST",
        body: JSON.stringify({ query: text, conversation_id: conversationId }),
      });
      setConversationId(result.conversation_id);
      setMessages((current) => [
        ...current,
        { role: "assistant", content: result.answer, citations: result.citations },
      ]);
      await loadData();
    } catch (err) {
      setMessages(prevMessages);
      setQuery(text);
      setError(err instanceof Error ? err.message : "Unable to process request");
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submitQuery();
  }

  function onTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submitQuery();
    }
  }

  async function openConversation(id: string) {
    setError(null);
    try {
      const detail = await api<{ messages: Array<{ role: "user" | "assistant"; content: string; citations: Citation[] }> }>(
        `/api/conversations/${id}`,
      );
      setConversationId(id);
      setMessages(detail.messages);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load conversation");
    }
  }

  function startNewChat() {
    setConversationId(null);
    setMessages([]);
    setQuery("");
    setError(null);
    textareaRef.current?.focus();
  }

  function applyStarterPrompt(prompt: string) {
    setQuery(prompt);
    textareaRef.current?.focus();
  }

  async function copyAnswer(content: string, index: number) {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedIndex(index);
      window.setTimeout(() => {
        setCopiedIndex((curr) => (curr === index ? null : curr));
      }, 1500);
    } catch {
      // clipboard unavailable
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
          <div className="brand" style={{ fontFamily: "'Outfit', 'Inter', sans-serif", fontSize: "1.2rem", fontWeight: 700, background: "linear-gradient(90deg, #60a5fa, #a78bfa)", WebkitBackgroundClip: "text", color: "transparent" }}>
            {user?.company_name || "ACME Corp"}
          </div>
          {user && (
            <span style={{
              display: "inline-flex",
              alignItems: "center",
              background: "linear-gradient(135deg, #059669 0%, #10b981 100%)",
              color: "#ffffff",
              fontWeight: 700,
              fontSize: "0.72rem",
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              padding: "0.22rem 0.65rem",
              borderRadius: "9999px",
              border: "1px solid rgba(255, 255, 255, 0.35)",
              boxShadow: "0 2px 8px rgba(16, 185, 129, 0.35), inset 0 1px 1px rgba(255, 255, 255, 0.45)",
            }}>
              {roleLabel}
            </span>
          )}
        </div>
        <div className="identity" style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
          <div ref={docsMenuRef} style={{ position: "relative" }}>
            <button
              type="button"
              className="linkish"
              onClick={() => setDocsOpen((open) => !open)}
              style={{ display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.88rem" }}
              aria-expanded={docsOpen}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
              My Documents ({documents.length})
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
            {docsOpen && (
              <div className="docs-dropdown">
                <div className="docs-dropdown-header">
                  Authorized Documents ({documents.length})
                </div>
                {documents.length === 0 ? (
                  <div style={{ padding: "1rem", color: "#64748b", fontSize: "0.85rem", textAlign: "center" }}>
                    No authorized documents.
                  </div>
                ) : (
                  <ul className="docs-dropdown-list">
                    {documents.map((doc) => (
                      <li key={doc.id} className="docs-dropdown-item">
                        <span className="docs-dropdown-title" title={doc.title}>
                          {doc.title}
                        </span>
                        <a
                          href={EmployeeApi.downloadDocumentUrl(doc.id)}
                          target="_blank"
                          rel="noreferrer"
                          className="docs-download-link"
                        >
                          Download
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div className="user-identity-wrap" style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "0" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <span style={{ fontWeight: 600 }}>{user?.full_name}</span>
              {user?.app_role === "ADMIN" && <AdminBadge />}
            </div>
            <span className="muted" style={{ fontSize: "0.8rem" }}>{user?.email}</span>
          </div>
        </div>
      </header>

      <div className="chat-layout">
        <aside className="sidebar" aria-label="Conversations">
          <div className="sidebar-nav">
            <button type="button" className="chat-new-btn" onClick={startNewChat}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              New chat
            </button>
            <div className="sidebar-section-label">Recent conversations</div>
            {history.length === 0 ? (
              <p className="muted" style={{ fontSize: "0.83rem", margin: "0.25rem 0 0 0.2rem" }}>
                Your previous conversations will appear here.
              </p>
            ) : (
              <ul className="history-list">
                {history.map((item) => (
                  <li key={item.id} style={{ width: "100%", overflow: "hidden" }}>
                    <button
                      type="button"
                      className={`history-item-btn${conversationId === item.id ? " active" : ""}`}
                      onClick={() => void openConversation(item.id)}
                      title={item.title}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                      </svg>
                      <span>{item.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <SidebarFooter fullName={user?.full_name} email={user?.email} onLogout={() => void logout()} />
        </aside>

        <section className="chat-main">
          <div className="chat-thread">
            <div className="chat-thread-inner">
              {messages.length === 0 ? (
                <div className="chat-welcome">
                  <div className="chat-welcome-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 2L4 5v6c0 5.25 3.4 10.15 8 11.5 4.6-1.35 8-6.25 8-11.5V5l-8-3z" />
                      <path d="M9 12l2 2 4-4" />
                    </svg>
                  </div>
                  <h1>How can I help, {firstName}?</h1>
                  <p className="chat-welcome-sub">
                    Ask questions about company knowledge. Answers are generated strictly from documents your <strong>{roleLabel}</strong> role is authorized to read.
                  </p>
                  <div className="chat-trust-pills">
                    <span className="chat-trust-pill">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      </svg>
                      Permission-aware
                    </span>
                    <span className="chat-trust-pill">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                      </svg>
                      {documents.length} authorized {documents.length === 1 ? "document" : "documents"}
                    </span>
                    <span className="chat-trust-pill">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      Verified citations
                    </span>
                  </div>
                  <div className="chat-prompts-grid">
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        className="chat-prompt-card"
                        onClick={() => applyStarterPrompt(prompt)}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <polyline points="12 16 16 12 12 8" />
                          <line x1="8" y1="12" x2="16" y2="12" />
                        </svg>
                        <span>{prompt}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <ol className="chat-messages-list">
                  {messages.map((message, index) => (
                    <li key={`${message.role}-${index}`} className={`chat-msg-row ${message.role}`}>
                      {message.role === "user" ? (
                        <div className="chat-user-bubble">{message.content}</div>
                      ) : (
                        <>
                          <div className="chat-assistant-avatar" aria-hidden="true">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M12 2L4 5v6c0 5.25 3.4 10.15 8 11.5 4.6-1.35 8-6.25 8-11.5V5l-8-3z" />
                            </svg>
                          </div>
                          <div className="chat-assistant-card">
                            <div className="chat-assistant-header">
                              <span className="chat-assistant-label">Knowledge Assistant</span>
                              <button
                                type="button"
                                className="chat-copy-btn"
                                onClick={() => void copyAnswer(message.content, index)}
                              >
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  {copiedIndex === index ? (
                                    <polyline points="20 6 9 17 4 12" />
                                  ) : (
                                    <>
                                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                    </>
                                  )}
                                </svg>
                                {copiedIndex === index ? "Copied" : "Copy"}
                              </button>
                            </div>
                            <p className="chat-assistant-text">{message.content}</p>
                            {message.citations && message.citations.length > 0 ? (
                              <div className="chat-citations">
                                {message.citations.map((citation) => (
                                  <span key={citation.source_id} className="chat-citation-chip">
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                      <polyline points="14 2 14 8 20 8" />
                                    </svg>
                                    {citation.title}
                                    {citation.page ? ` · p.${citation.page}` : ""}
                                    {citation.section ? ` · ${citation.section}` : ""}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </>
                      )}
                    </li>
                  ))}
                  {busy ? (
                    <li className="chat-msg-row assistant">
                      <div className="chat-assistant-avatar" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M12 2L4 5v6c0 5.25 3.4 10.15 8 11.5 4.6-1.35 8-6.25 8-11.5V5l-8-3z" />
                        </svg>
                      </div>
                      <div className="chat-assistant-card" style={{ maxWidth: "fit-content" }}>
                        <div className="chat-thinking">
                          <div className="chat-dots" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                          </div>
                          Searching authorized sources…
                        </div>
                      </div>
                    </li>
                  ) : null}
                </ol>
              )}

              {error ? (
                <div
                  role="alert"
                  style={{
                    background: "#fef2f2",
                    border: "1px solid #fecaca",
                    color: "#991b1b",
                    padding: "0.7rem 0.95rem",
                    borderRadius: "10px",
                    fontSize: "0.88rem",
                    fontWeight: 500,
                    marginTop: "0.75rem",
                  }}
                >
                  {error}
                </div>
              ) : null}
              <div ref={messagesEndRef} />
            </div>
          </div>

          <div className="chat-composer-dock">
            <form className="chat-composer-inner" onSubmit={onSubmit}>
              <label className="sr-only" htmlFor="query">
                Question
              </label>
              <div className="chat-composer-box">
                <textarea
                  ref={textareaRef}
                  id="query"
                  rows={1}
                  className="chat-composer-textarea"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onTextareaKeyDown}
                  placeholder="Ask about company information you are authorized to access…"
                  required
                />
                <button
                  type="submit"
                  className="chat-send-btn"
                  disabled={busy || !query.trim()}
                >
                  <span>{busy ? "Sending" : "Send"}</span>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="22" y1="2" x2="11" y2="13" />
                    <polygon points="22 2 15 22 11 13 2 9 22 2" />
                  </svg>
                </button>
              </div>
              <div className="chat-composer-hint">
                <span>Press Enter to send · Shift+Enter for a new line</span>
                <span>Access-controlled · Grounded in {documents.length} authorized {documents.length === 1 ? "doc" : "docs"}</span>
              </div>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
}

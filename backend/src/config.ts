import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

export type EnvironmentMode = "development" | "test" | "production";
export type SameSiteMode = "lax" | "strict" | "none";
export type LlmProviderMode = "local" | "ollama" | "llamacpp" | "openai-compatible" | "extractive";
export type EmbeddingProviderMode = "local" | "hash" | "openai-compatible";
export type VectorDbMode = "pgvector" | "json";
export type RerankerProviderMode = "none" | "local";

export interface Settings {
  appName: string;
  environment: EnvironmentMode;
  debug: boolean;
  companyPrefix: string;

  databaseUrl: string;
  storagePath: string;

  jwtSecret: string;
  sessionSecret: string;
  accessTokenMinutes: number;
  refreshTokenDays: number;
  cookieSecure: boolean;
  cookieSamesite: SameSiteMode;
  cookieDomain: string | null;

  corsOrigins: string;
  corsOriginList: string[];

  llmProvider: LlmProviderMode;
  llmModel: string;
  llmBaseUrl: string;
  openaiApiKey: string | null;
  openaiBaseUrl: string;

  embeddingProvider: EmbeddingProviderMode;
  embeddingModel: string;
  embeddingDim: number;
  embeddingApiUrl: string;
  embeddingApiKey: string | null;

  vectorDb: VectorDbMode;
  rerankerProvider: RerankerProviderMode;
  rerankerModel: string;

  maxUploadMb: number;
  topK: number;
  rerankTopK: number;
  chunkSize: number;
  chunkOverlap: number;
  maxContextTokens: number;

  loginMaxAttempts: number;
  loginLockoutSeconds: number;
  rateLimitLogin: string;
  rateLimitChat: string;
  rateLimitDefault: string;

  seedOnStartup: boolean;

  smtpHost: string;
  smtpPort: number;
  smtpUser: string | null;
  smtpPassword: string | null;
  smtpFromEmail: string | null;
  smtpFromName: string;
}

function loadEnvFile(): void {
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "backend/.env"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate, override: false });
      break;
    }
  }
}

function parseBool(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined || val === "") return fallback;
  const norm = val.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(norm)) return true;
  if (["0", "false", "no", "off"].includes(norm)) return false;
  return fallback;
}

function parseIntVal(val: string | undefined, fallback: number): number {
  if (val === undefined || val === "") return fallback;
  const parsed = Number.parseInt(val, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function nonEmpty(val: string | undefined): string | null {
  if (val === undefined) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

let cachedSettings: Settings | null = null;

export function clearSettingsCache(): void {
  cachedSettings = null;
}

export function getSettings(): Settings {
  if (cachedSettings) return cachedSettings;
  loadEnvFile();

  const env = process.env;
  const environment = (env.ENVIRONMENT || "development") as EnvironmentMode;
  const jwtSecret = env.JWT_SECRET || "change-me-jwt-secret-min-32-chars-long!!";
  const sessionSecret = env.SESSION_SECRET || "change-me-session-secret-min-32-chars!!";

  if (jwtSecret.length < 32 || sessionSecret.length < 32) {
    throw new Error("Secrets must be at least 32 characters");
  }

  if (environment !== "test") {
    if (jwtSecret.includes("change-me") || sessionSecret.includes("change-me")) {
      console.warn(
        "SECURITY WARNING: Default 'change-me' secrets are being used in a non-test environment. Please update JWT_SECRET and SESSION_SECRET.",
      );
    }
  }

  const corsOrigins = env.CORS_ORIGINS || "http://localhost:5173,http://localhost:3000";

  cachedSettings = {
    appName: env.APP_NAME || "Permission-Aware RAG",
    environment,
    debug: parseBool(env.DEBUG, false),
    companyPrefix: env.COMPANY_PREFIX || "ACME",

    databaseUrl: env.DATABASE_URL || "postgresql+psycopg2://rag:rag@localhost:5432/permission_rag",
    storagePath: env.STORAGE_PATH || "./data/uploads",

    jwtSecret,
    sessionSecret,
    accessTokenMinutes: parseIntVal(env.ACCESS_TOKEN_MINUTES, 15),
    refreshTokenDays: parseIntVal(env.REFRESH_TOKEN_DAYS, 7),
    cookieSecure: parseBool(env.COOKIE_SECURE, false),
    cookieSamesite: (env.COOKIE_SAMESITE || "lax") as SameSiteMode,
    cookieDomain: nonEmpty(env.COOKIE_DOMAIN),

    corsOrigins,
    corsOriginList: corsOrigins
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),

    llmProvider: (env.LLM_PROVIDER || "extractive") as LlmProviderMode,
    llmModel: env.LLM_MODEL || "llama3.2",
    llmBaseUrl: env.LLM_BASE_URL || "http://localhost:11434",
    openaiApiKey: nonEmpty(env.OPENAI_API_KEY),
    openaiBaseUrl: env.OPENAI_BASE_URL || "https://api.openai.com/v1",

    embeddingProvider: (env.EMBEDDING_PROVIDER || "hash") as EmbeddingProviderMode,
    embeddingModel: env.EMBEDDING_MODEL || "BAAI/bge-small-en-v1.5",
    embeddingDim: parseIntVal(env.EMBEDDING_DIM, 384),
    embeddingApiUrl: env.EMBEDDING_API_URL || "https://api.openai.com/v1",
    embeddingApiKey: nonEmpty(env.EMBEDDING_API_KEY),

    vectorDb: (env.VECTOR_DB || "pgvector") as VectorDbMode,
    rerankerProvider: (env.RERANKER_PROVIDER || "none") as RerankerProviderMode,
    rerankerModel: env.RERANKER_MODEL || "BAAI/bge-reranker-base",

    maxUploadMb: parseIntVal(env.MAX_UPLOAD_MB, 20),
    topK: parseIntVal(env.TOP_K, 12),
    rerankTopK: parseIntVal(env.RERANK_TOP_K, 5),
    chunkSize: parseIntVal(env.CHUNK_SIZE, 600),
    chunkOverlap: parseIntVal(env.CHUNK_OVERLAP, 80),
    maxContextTokens: parseIntVal(env.MAX_CONTEXT_TOKENS, 2500),

    loginMaxAttempts: parseIntVal(env.LOGIN_MAX_ATTEMPTS, 8),
    loginLockoutSeconds: parseIntVal(env.LOGIN_LOCKOUT_SECONDS, 300),
    rateLimitLogin: env.RATE_LIMIT_LOGIN || "10/minute",
    rateLimitChat: env.RATE_LIMIT_CHAT || "30/minute",
    rateLimitDefault: env.RATE_LIMIT_DEFAULT || "120/minute",

    seedOnStartup: parseBool(env.SEED_ON_STARTUP, false),

    smtpHost: env.SMTP_HOST || "smtp.gmail.com",
    smtpPort: parseIntVal(env.SMTP_PORT, 587),
    smtpUser: nonEmpty(env.SMTP_USER),
    smtpPassword: nonEmpty(env.SMTP_PASSWORD),
    smtpFromEmail: nonEmpty(env.SMTP_FROM_EMAIL),
    smtpFromName: env.SMTP_FROM_NAME || "RAG ASSISTANT",
  };

  return cachedSettings;
}

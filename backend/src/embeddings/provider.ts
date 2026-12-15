import crypto from "node:crypto";
import path from "node:path";
import type { Settings } from "../config.js";
import { getSettings } from "../config.js";

export interface EmbeddingProvider {
  readonly dim: number;
  embedTexts(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export class HashEmbeddingProvider implements EmbeddingProvider {
  public readonly dim: number;

  constructor(dim = 384) {
    this.dim = dim;
  }

  async embedTexts(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.embedOne(t));
  }

  async embedQuery(text: string): Promise<number[]> {
    return this.embedOne(text);
  }

  private embedOne(text: string): number[] {
    const vec = new Float64Array(this.dim);
    let tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    if (tokens.length === 0) {
      tokens = [""];
    }
    for (const token of tokens) {
      const digest = crypto.createHash("sha256").update(token, "utf8").digest();
      const shaLimit = Math.min(digest.length, this.dim);
      for (let i = 0; i < shaLimit; i++) {
        vec[i % this.dim] += digest[i] / 255.0;
      }
      const extra = crypto.createHash("md5").update(token, "utf8").digest();
      for (let i = 0; i < extra.length; i++) {
        vec[(i * 7) % this.dim] += (extra[i] / 255.0) * 0.5;
      }
    }
    let sumSq = 0;
    for (let i = 0; i < this.dim; i++) {
      sumSq += vec[i] * vec[i];
    }
    const norm = Math.sqrt(sumSq);
    if (norm === 0) {
      return Array.from(vec);
    }
    const out = new Array<number>(this.dim);
    for (let i = 0; i < this.dim; i++) {
      out[i] = vec[i] / norm;
    }
    return out;
  }
}

type FeatureExtractor = (
  texts: string[],
  options: { pooling: "cls" | "mean"; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

const localModelCache = new Map<string, Promise<FeatureExtractor>>();

async function loadLocalExtractor(modelName: string): Promise<FeatureExtractor> {
  let cached = localModelCache.get(modelName);
  if (cached) return cached;
  cached = (async () => {
    const { pipeline, env } = await import("@huggingface/transformers");
    env.cacheDir = path.resolve(process.cwd(), ".cache", "huggingface");
    const extractor = await pipeline("feature-extraction", modelName, { dtype: "fp32" });
    return extractor as unknown as FeatureExtractor;
  })();
  localModelCache.set(modelName, cached);
  try {
    return await cached;
  } catch (err) {
    localModelCache.delete(modelName);
    throw err;
  }
}

export class LocalEmbeddingProvider implements EmbeddingProvider {
  public readonly dim: number;
  private readonly modelName: string;
  private readonly pooling: "cls" | "mean";

  constructor(modelName: string, dim: number) {
    this.modelName = modelName;
    this.dim = dim;
    // BGE models use CLS token pooling per 1_Pooling/config.json; MiniLM/MPNet use mean pooling.
    this.pooling = modelName.toLowerCase().includes("bge") ? "cls" : "mean";
  }

  async embedTexts(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    try {
      const extractor = await loadLocalExtractor(this.modelName);
      const tensor = await extractor(texts, { pooling: this.pooling, normalize: true });
      return tensor.tolist();
    } catch {
      return new HashEmbeddingProvider(this.dim).embedTexts(texts);
    }
  }

  async embedQuery(text: string): Promise<number[]> {
    const res = await this.embedTexts([text]);
    return res[0];
  }
}

export class OpenAICompatibleEmbeddingProvider implements EmbeddingProvider {
  public readonly dim: number;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string | null;

  constructor(baseUrl: string, model: string, apiKey: string | null, dim: number) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.model = model;
    this.apiKey = apiKey;
    this.dim = dim;
  }

  async embedTexts(texts: string[]): Promise<number[][]> {
    if (!this.apiKey) {
      return new HashEmbeddingProvider(this.dim).embedTexts(texts);
    }
    const resp = await fetch(`${this.baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ model: this.model, input: texts }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!resp.ok) {
      throw new Error(`Embedding request failed with status ${resp.status}`);
    }
    const json = (await resp.json()) as { data: Array<{ index: number; embedding: number[] }> };
    const ordered = [...json.data].sort((a, b) => a.index - b.index);
    return ordered.map((item) => item.embedding);
  }

  async embedQuery(text: string): Promise<number[]> {
    const res = await this.embedTexts([text]);
    return res[0];
  }
}

export function buildEmbeddingProvider(settings?: Settings): EmbeddingProvider {
  const s = settings ?? getSettings();
  if (s.embeddingProvider === "local") {
    return new LocalEmbeddingProvider(s.embeddingModel, s.embeddingDim);
  }
  if (s.embeddingProvider === "openai-compatible") {
    return new OpenAICompatibleEmbeddingProvider(
      s.embeddingApiUrl || s.openaiBaseUrl,
      s.embeddingModel,
      s.embeddingApiKey || s.openaiApiKey,
      s.embeddingDim,
    );
  }
  return new HashEmbeddingProvider(s.embeddingDim);
}

import path from "node:path";
import type { Settings } from "../config.js";
import { getSettings } from "../config.js";
import type { VectorHit } from "../retrieval/vectorStore.js";

export interface Reranker {
  rerank(query: string, hits: VectorHit[], topK: number): Promise<VectorHit[]>;
}

function countOccurrences(text: string, term: string): number {
  if (!term) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = text.indexOf(term, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + term.length;
  }
  return count;
}

export class KeywordReranker implements Reranker {
  async rerank(query: string, hits: VectorHit[], topK: number): Promise<VectorHit[]> {
    const terms = query
      .split(/\s+/)
      .map((t) => t.toLowerCase())
      .filter((t) => t.trim().length > 0);
    const scored: Array<{ score: number; hit: VectorHit }> = [];
    for (const hit of hits) {
      const text = hit.content.toLowerCase();
      let lexical = 0;
      for (const term of terms) {
        lexical += countOccurrences(text, term);
      }
      const combined = hit.score + 0.15 * lexical;
      scored.push({ score: combined, hit });
    }
    scored.sort((a, b) => b.score - a.score);
    const out: VectorHit[] = [];
    for (const item of scored.slice(0, topK)) {
      item.hit.score = item.score;
      out.push(item.hit);
    }
    return out;
  }
}

type CrossEncoderPair = {
  tokenizer: (
    text: string,
    opts: { text_pair: string; padding: boolean; truncation: boolean; max_length: number },
  ) => Promise<unknown>;
  model: (inputs: unknown) => Promise<{ logits: { data: Float32Array | number[] } }>;
};

const crossEncoderCache = new Map<string, Promise<CrossEncoderPair>>();

async function loadCrossEncoder(modelName: string): Promise<CrossEncoderPair> {
  let cached = crossEncoderCache.get(modelName);
  if (cached) return cached;
  cached = (async () => {
    const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import(
      "@huggingface/transformers"
    );
    env.cacheDir = path.resolve(process.cwd(), ".cache", "huggingface");
    const tokenizer = await AutoTokenizer.from_pretrained(modelName);
    const model = await AutoModelForSequenceClassification.from_pretrained(modelName, {
      dtype: "fp32",
    });
    return { tokenizer, model } as unknown as CrossEncoderPair;
  })();
  crossEncoderCache.set(modelName, cached);
  try {
    return await cached;
  } catch (err) {
    crossEncoderCache.delete(modelName);
    throw err;
  }
}

export class LocalCrossEncoderReranker implements Reranker {
  constructor(private readonly modelName: string) {}

  async rerank(query: string, hits: VectorHit[], topK: number): Promise<VectorHit[]> {
    if (hits.length === 0) return [];
    try {
      const { tokenizer, model } = await loadCrossEncoder(this.modelName);
      const scored: Array<{ score: number; hit: VectorHit }> = [];
      for (const hit of hits) {
        const inputs = await tokenizer(query, {
          text_pair: hit.content,
          padding: true,
          truncation: true,
          max_length: 512,
        });
        const output = await model(inputs);
        const score = Number(output.logits.data[0]);
        scored.push({ score, hit });
      }
      scored.sort((a, b) => b.score - a.score);
      const out: VectorHit[] = [];
      for (const item of scored.slice(0, topK)) {
        item.hit.score = item.score;
        out.push(item.hit);
      }
      return out;
    } catch {
      return new KeywordReranker().rerank(query, hits, topK);
    }
  }
}

export function buildReranker(settings?: Settings): Reranker {
  const s = settings ?? getSettings();
  if (s.rerankerProvider === "local") {
    return new LocalCrossEncoderReranker(s.rerankerModel);
  }
  return new KeywordReranker();
}

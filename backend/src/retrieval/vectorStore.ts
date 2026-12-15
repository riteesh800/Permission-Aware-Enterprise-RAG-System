import pgvector from "pgvector";
import { getSettings } from "../config.js";
import type { DatabaseClient, DbRow } from "../database.js";

export interface VectorHit {
  chunk_id: string;
  document_id: string;
  score: number;
  content: string;
  chunk_index: number;
  section_title: string | null;
  page_number: number | null;
  source_location: string | null;
}

export interface DocumentChunkRow extends DbRow {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  section_title: string | null;
  page_number: number | null;
  source_location: string | null;
  embedding_json: string | null;
}

function toHit(chunk: DocumentChunkRow, score: number): VectorHit {
  return {
    chunk_id: chunk.id,
    document_id: chunk.document_id,
    score,
    content: chunk.content,
    chunk_index: Number(chunk.chunk_index),
    section_title: chunk.section_title ?? null,
    page_number: chunk.page_number !== null && chunk.page_number !== undefined ? Number(chunk.page_number) : null,
    source_location: chunk.source_location ?? null,
  };
}

function l2Normalize(vec: number[]): Float64Array | null {
  const arr = new Float64Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = Number(vec[i]);
    arr[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return null;
  for (let i = 0; i < arr.length; i++) {
    arr[i] /= norm;
  }
  return arr;
}

function dot(a: Float64Array, b: Float64Array): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

export class SqlVectorStore {
  constructor(private readonly db: DatabaseClient) {}

  private usePgvector(): boolean {
    const settings = getSettings();
    return settings.vectorDb === "pgvector" && this.db.isPostgres();
  }

  async upsertChunks(chunks: DocumentChunkRow[], embeddings: number[][]): Promise<void> {
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const emb = embeddings[i];
      await this.db.execute("UPDATE document_chunks SET embedding_json = ? WHERE id = ?", [
        JSON.stringify(emb),
        chunk.id,
      ]);
    }
    if (!this.usePgvector()) return;
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const emb = embeddings[i];
      try {
        await this.db.execute(
          "UPDATE document_chunks SET embedding = CAST(? AS vector) WHERE id = ?",
          [pgvector.toSql(emb), chunk.id],
        );
      } catch {
        return;
      }
    }
  }

  async deleteDocumentChunks(documentId: string): Promise<void> {
    await this.db.execute("DELETE FROM document_chunks WHERE document_id = ?", [documentId]);
  }

  async search(
    queryEmbedding: number[],
    allowedDocumentIds: string[],
    topK: number,
  ): Promise<VectorHit[]> {
    if (allowedDocumentIds.length === 0) return [];
    if (this.usePgvector()) {
      const pgHits = await this.pgvectorSearch(queryEmbedding, allowedDocumentIds, topK);
      if (pgHits !== null) return pgHits;
    }
    return this.jsonSearch(queryEmbedding, allowedDocumentIds, topK);
  }

  private async pgvectorSearch(
    queryEmbedding: number[],
    allowedDocumentIds: string[],
    topK: number,
  ): Promise<VectorHit[] | null> {
    try {
      const placeholders = allowedDocumentIds.map(() => "?").join(", ");
      const rows = await this.db.queryAll<{ id: string }>(
        `SELECT id
         FROM document_chunks
         WHERE document_id IN (${placeholders})
           AND embedding IS NOT NULL
         ORDER BY embedding <=> CAST(? AS vector)
         LIMIT ?`,
        [...allowedDocumentIds, pgvector.toSql(queryEmbedding), topK],
      );
      if (rows.length === 0) return [];
      const ids = rows.map((r) => r.id);
      const idPlaceholders = ids.map(() => "?").join(", ");
      const chunks = await this.db.queryAll<DocumentChunkRow>(
        `SELECT * FROM document_chunks WHERE id IN (${idPlaceholders})`,
        ids,
      );
      const byId = new Map(chunks.map((c) => [c.id, c]));
      const q = l2Normalize(queryEmbedding);
      if (!q) return [];
      const hits: VectorHit[] = [];
      for (let rank = 0; rank < ids.length; rank++) {
        const chunk = byId.get(ids[rank]);
        if (!chunk || !chunk.embedding_json) continue;
        const vec = l2Normalize(JSON.parse(chunk.embedding_json) as number[]);
        const score = vec ? dot(q, vec) : 1.0 / (rank + 1);
        hits.push(toHit(chunk, score));
      }
      return hits;
    } catch {
      return null;
    }
  }

  private async jsonSearch(
    queryEmbedding: number[],
    allowedDocumentIds: string[],
    topK: number,
  ): Promise<VectorHit[]> {
    const q = l2Normalize(queryEmbedding);
    if (!q) return [];
    const placeholders = allowedDocumentIds.map(() => "?").join(", ");
    const chunks = await this.db.queryAll<DocumentChunkRow>(
      `SELECT * FROM document_chunks
       WHERE document_id IN (${placeholders})
         AND embedding_json IS NOT NULL`,
      allowedDocumentIds,
    );
    const scored: VectorHit[] = [];
    for (const chunk of chunks) {
      if (!chunk.embedding_json) continue;
      const vec = l2Normalize(JSON.parse(chunk.embedding_json) as number[]);
      if (!vec) continue;
      scored.push(toHit(chunk, dot(q, vec)));
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }
}

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
}

export async function bm25Search(
  db: DatabaseClient,
  query: string,
  allowedDocumentIds: string[],
  topK: number,
): Promise<VectorHit[]> {
  if (allowedDocumentIds.length === 0 || !query.trim()) return [];
  const qTerms = tokenize(query);
  if (qTerms.length === 0) return [];

  const placeholders = allowedDocumentIds.map(() => "?").join(", ");
  const chunks = await db.queryAll<DocumentChunkRow>(
    `SELECT * FROM document_chunks WHERE document_id IN (${placeholders})`,
    allowedDocumentIds,
  );
  if (chunks.length === 0) return [];

  const tokenized = chunks.map((c) => tokenize(c.content));
  const nDocs = chunks.length;
  const avgdl = tokenized.reduce((acc, toks) => acc + toks.length, 0) / nDocs;

  const df = new Map<string, number>();
  for (const toks of tokenized) {
    for (const term of new Set(toks)) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }

  const k1 = 1.5;
  const b = 0.75;
  const hits: VectorHit[] = [];

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const toks = tokenized[i];
    if (toks.length === 0) continue;

    const tf = new Map<string, number>();
    for (const tok of toks) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    const dl = toks.length;
    let score = 0;
    for (const term of qTerms) {
      const freq = tf.get(term);
      if (!freq) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (nDocs - docFreq + 0.5) / (docFreq + 0.5));
      const denom = freq + k1 * (1 - b + (b * dl) / avgdl);
      score += idf * ((freq * (k1 + 1)) / denom);
    }
    if (score > 0) {
      hits.push(toHit(chunk, score));
    }
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, topK);
}

export async function lexicalSearch(
  db: DatabaseClient,
  query: string,
  allowedDocumentIds: string[],
  topK: number,
): Promise<VectorHit[]> {
  return bm25Search(db, query, allowedDocumentIds, topK);
}

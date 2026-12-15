import type { AuthUser } from "../auth/service.js";
import { AuthorizationService, type DocumentAclRow, type DocumentRow } from "../authorization/service.js";
import type { Settings } from "../config.js";
import { getSettings } from "../config.js";
import type { DatabaseClient } from "../database.js";
import { type EmbeddingProvider, buildEmbeddingProvider } from "../embeddings/provider.js";
import { IngestionStatus } from "../models/enums.js";
import { type Reranker, buildReranker } from "../reranking/reranker.js";
import {
  type DocumentChunkRow,
  SqlVectorStore,
  type VectorHit,
  bm25Search,
} from "./vectorStore.js";
import { toBool } from "../utils/dates.js";

export interface AuthorizedChunk {
  chunk_id: string;
  document_id: string;
  document_title: string;
  content: string;
  score: number;
  page_number: number | null;
  section_title: string | null;
  source_location: string | null;
}

export function mergeHits(vectorHits: VectorHit[], keywordHits: VectorHit[]): VectorHit[] {
  const scores = new Map<string, number>();
  const byId = new Map<string, VectorHit>();

  const add = (hits: VectorHit[]) => {
    for (let rank = 0; rank < hits.length; rank++) {
      const hit = hits[rank];
      scores.set(hit.chunk_id, (scores.get(hit.chunk_id) ?? 0) + 1.0 / (60 + rank));
      byId.set(hit.chunk_id, hit);
    }
  };

  add(vectorHits);
  add(keywordHits);

  const merged: VectorHit[] = [];
  for (const [chunkId, score] of scores.entries()) {
    const hit = byId.get(chunkId)!;
    hit.score = score;
    merged.push(hit);
  }
  merged.sort((a, b) => b.score - a.score);
  return merged;
}

export class Retriever {
  private readonly settings: Settings;
  private readonly embeddings: EmbeddingProvider;
  private readonly vectors: SqlVectorStore;
  private readonly authz: AuthorizationService;
  private readonly reranker: Reranker;

  constructor(
    private readonly db: DatabaseClient,
    settings?: Settings,
    embeddings?: EmbeddingProvider,
  ) {
    this.settings = settings ?? getSettings();
    this.embeddings = embeddings ?? buildEmbeddingProvider(this.settings);
    this.vectors = new SqlVectorStore(db);
    this.authz = new AuthorizationService(db);
    this.reranker = buildReranker(this.settings);
  }

  async retrieve(user: AuthUser, query: string): Promise<[AuthorizedChunk[], number]> {
    const allowedIds = await this.authz.allowedDocumentIdsSubquery(user);
    if (allowedIds.length === 0) {
      return [[], 0];
    }
    const queryVec = await this.embeddings.embedQuery(query);
    const vectorHits = await this.vectors.search(queryVec, allowedIds, this.settings.topK);
    const keywordHits = await bm25Search(this.db, query, allowedIds, this.settings.topK);
    const merged = mergeHits(vectorHits, keywordHits);
    const reranked = await this.reranker.rerank(query, merged, this.settings.rerankTopK);
    return this.recheck(user, reranked);
  }

  private async recheck(user: AuthUser, hits: VectorHit[]): Promise<[AuthorizedChunk[], number]> {
    let denied = 0;
    const out: AuthorizedChunk[] = [];
    const seen = new Set<string>();

    for (const hit of hits) {
      if (seen.has(hit.chunk_id)) continue;
      seen.add(hit.chunk_id);

      const document = await this.db.queryOne<DocumentRow>(
        "SELECT * FROM documents WHERE id = ?",
        [hit.document_id],
      );
      if (!document) {
        denied += 1;
        continue;
      }
      if (
        document.ingestion_status !== IngestionStatus.COMPLETED ||
        !toBool(document.is_searchable)
      ) {
        denied += 1;
        continue;
      }
      const acls = await this.db.queryAll<DocumentAclRow>(
        "SELECT * FROM document_acl WHERE document_id = ?",
        [document.id],
      );
      if (!(await this.authz.canReadDocument(user, document, acls))) {
        denied += 1;
        continue;
      }
      const chunk = await this.db.queryOne<DocumentChunkRow>(
        "SELECT * FROM document_chunks WHERE id = ?",
        [hit.chunk_id],
      );
      if (!chunk || chunk.document_id !== document.id) {
        denied += 1;
        continue;
      }
      out.push({
        chunk_id: chunk.id,
        document_id: document.id,
        document_title: document.title,
        content: chunk.content,
        score: hit.score,
        page_number:
          chunk.page_number !== null && chunk.page_number !== undefined
            ? Number(chunk.page_number)
            : null,
        section_title: chunk.section_title ?? null,
        source_location: chunk.source_location ?? null,
      });
    }

    return [out, denied];
  }
}

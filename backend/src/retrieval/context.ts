import type { Settings } from "../config.js";
import { getSettings } from "../config.js";
import type { AuthorizedChunk } from "./retriever.js";

export const SAFE_INSUFFICIENT = "I don't have enough authorized information to answer that.";

const STOP = new Set([
  "what",
  "which",
  "when",
  "where",
  "does",
  "have",
  "about",
  "show",
  "list",
  "tell",
  "give",
  "that",
  "this",
  "with",
  "from",
  "another",
  "employee",
  "information",
  "please",
  "exist",
  "files",
  "confidential",
]);

export function queryTerms(query: string): Set<string> {
  const matches = query.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
  const out = new Set<string>();
  for (const m of matches) {
    if (!STOP.has(m)) out.add(m);
  }
  return out;
}

export function relevantAuthorizedChunks(
  query: string,
  chunks: AuthorizedChunk[],
): AuthorizedChunk[] {
  const terms = queryTerms(query);
  if (terms.size === 0) return chunks;
  return chunks.filter((chunk) => {
    const lower = chunk.content.toLowerCase();
    for (const term of terms) {
      if (lower.includes(term)) return true;
    }
    return false;
  });
}

export function buildAuthorizedContext(chunks: AuthorizedChunk[], settings?: Settings): string {
  const s = settings ?? getSettings();
  if (chunks.length === 0) return "";
  const parts: string[] = [];
  let used = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const block =
      `SOURCE ${i + 1}\n` +
      `Title: ${chunk.document_title}\n` +
      `Page: ${chunk.page_number || "n/a"}\n` +
      `Section: ${chunk.section_title || "n/a"}\n` +
      "CONTENT START\n" +
      `${chunk.content}\n` +
      "CONTENT END\n" +
      "END SOURCE";
    const tokens = Math.max(1, block.trim().split(/\s+/).length);
    if (used + tokens > s.maxContextTokens) break;
    parts.push(block);
    used += tokens;
  }
  return parts.join("\n\n");
}

export interface CitationItem {
  title: string;
  page: number | null;
  section: string | null;
  source_id: string;
}

export function citationsFrom(chunks: AuthorizedChunk[]): CitationItem[] {
  const out: CitationItem[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    if (seen.has(chunk.chunk_id)) continue;
    seen.add(chunk.chunk_id);
    out.push({
      title: chunk.document_title,
      page: chunk.page_number,
      section: chunk.section_title,
      source_id: chunk.chunk_id,
    });
  }
  return out;
}

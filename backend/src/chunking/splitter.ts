export interface RawChunk {
  content: string;
  chunk_index: number;
  section_title: string | null;
  page_number: number | null;
  source_location: string | null;
}

function approxTokens(text: string): number {
  const words = text.trim() ? text.trim().split(/\s+/) : [];
  return Math.max(1, words.length);
}

export function splitText(
  text: string,
  chunkSize = 600,
  overlap = 80,
  pageNumber: number | null = null,
  sectionTitle: string | null = null,
): RawChunk[] {
  const cleaned = text.replace(/\r\n?/g, "\n").trim();
  if (!cleaned) return [];

  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const pieces: string[] = [];
  let buf = "";

  for (const para of paragraphs) {
    if (approxTokens(para) > chunkSize) {
      if (buf) {
        pieces.push(buf.trim());
        buf = "";
      }
      const words = para.split(/\s+/).filter(Boolean);
      const step = Math.max(1, chunkSize - overlap);
      for (let i = 0; i < words.length; i += step) {
        pieces.push(words.slice(i, i + chunkSize).join(" "));
      }
      continue;
    }

    if (approxTokens(buf) + approxTokens(para) <= chunkSize) {
      buf = `${buf}\n\n${para}`.trim();
    } else {
      if (buf) {
        pieces.push(buf);
      }
      buf = para;
    }
  }
  if (buf) {
    pieces.push(buf);
  }

  const overlapped: string[] = [];
  let prevTail = "";
  for (const piece of pieces) {
    const combined = prevTail ? `${prevTail} ${piece}`.trim() : piece;
    overlapped.push(combined);
    const words = combined.split(/\s+/).filter(Boolean);
    prevTail = overlap > 0 && words.length > overlap ? words.slice(-overlap).join(" ") : "";
  }

  return overlapped
    .map((item, idx) => ({
      content: item,
      chunk_index: idx,
      section_title: sectionTitle,
      page_number: pageNumber,
      source_location: `chunk:${idx}`,
    }))
    .filter((chunk) => chunk.content.trim().length > 0);
}

export function splitTabularRows(
  headers: string[],
  rows: string[][],
  sheetName: string | null = null,
  maxRowsPerChunk = 8,
): RawChunk[] {
  const chunks: RawChunk[] = [];
  const headerLine = headers.join(" | ");
  for (let start = 0; start < rows.length; start += maxRowsPerChunk) {
    const batch = rows.slice(start, start + maxRowsPerChunk);
    const lines = [headerLine];
    for (const row of batch) {
      lines.push(row.join(" | "));
    }
    const content = lines.join("\n");
    const idx = chunks.length;
    const location = `${sheetName || "sheet"}:rows:${start + 1}-${start + batch.length}`;
    chunks.push({
      content,
      chunk_index: idx,
      section_title: sheetName,
      page_number: null,
      source_location: location,
    });
  }
  return chunks;
}

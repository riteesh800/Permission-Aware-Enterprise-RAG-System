import crypto from "node:crypto";
import path from "node:path";
import { parse as parseCsv } from "csv-parse/sync";
import ExcelJS from "exceljs";
import { XMLParser } from "fast-xml-parser";
import JSZip from "jszip";
import * as mupdf from "mupdf";
import { type RawChunk, splitTabularRows, splitText } from "../chunking/splitter.js";
import type { Settings } from "../config.js";
import { HttpError } from "../errors.js";

export const ALLOWED_EXTENSIONS = new Set([".pdf", ".docx", ".txt", ".md", ".csv", ".xlsx"]);

export function sanitizeFilename(name: string): string {
  const base = path.basename(name);
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 200);
  return cleaned || "upload.bin";
}

export function validateUpload(
  filename: string,
  _contentType: string | null | undefined,
  size: number,
  settings: Settings,
): string {
  const ext = path.extname(filename).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new HttpError(400, "Unsupported file type");
  }
  const maxBytes = settings.maxUploadMb * 1024 * 1024;
  if (size <= 0 || size > maxBytes) {
    throw new HttpError(400, "Invalid file size");
  }
  return ext;
}

export function storageName(ext: string): string {
  return `${crypto.randomUUID().replace(/-/g, "")}${ext}`;
}

export function sha256Bytes(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function looksLikeText(data: Buffer): boolean {
  const sample = data.subarray(0, 8192);
  return !sample.includes(0);
}

export class MalwareScanner {
  scan(data: Buffer, filename: string): void {
    if (!data || data.length === 0) {
      throw new HttpError(400, "Invalid file size");
    }
    const startsWithBytes = (prefix: number[]) =>
      data.length >= prefix.length && prefix.every((b, i) => data[i] === b);

    if (
      startsWithBytes([0x4d, 0x5a]) || // MZ
      startsWithBytes([0x7f, 0x45, 0x4c, 0x46]) || // \x7fELF
      startsWithBytes([0xca, 0xfe, 0xba, 0xbe]) || // \xca\xfe\xba\xbe
      startsWithBytes([0xfe, 0xed, 0xfa]) // \xfe\xed\xfa
    ) {
      throw new HttpError(400, "Unsupported file type");
    }

    const lowered = filename.toLowerCase();
    for (const badExt of [".exe", ".dll", ".bat", ".cmd", ".ps1", ".sh"]) {
      if (lowered.endsWith(badExt)) {
        throw new HttpError(400, "Unsupported file type");
      }
    }

    const ext = path.extname(filename).toLowerCase();
    if (ext === ".pdf" && !data.subarray(0, 4).equals(Buffer.from("%PDF"))) {
      throw new HttpError(400, "Unsupported file type");
    }
    if ((ext === ".docx" || ext === ".xlsx") && !data.subarray(0, 2).equals(Buffer.from("PK"))) {
      throw new HttpError(400, "Unsupported file type");
    }
    if ((ext === ".txt" || ext === ".md" || ext === ".csv") && !looksLikeText(data)) {
      throw new HttpError(400, "Unsupported file type");
    }
  }
}

export async function extractChunks(
  data: Buffer,
  ext: string,
  settings: Settings,
): Promise<RawChunk[]> {
  if (ext === ".pdf") {
    return extractPdf(data, settings);
  }
  if (ext === ".docx") {
    return extractDocx(data, settings);
  }
  if (ext === ".txt" || ext === ".md") {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(data);
    return splitText(text, settings.chunkSize, settings.chunkOverlap);
  }
  if (ext === ".csv") {
    return extractCsv(data);
  }
  if (ext === ".xlsx") {
    return extractXlsx(data);
  }
  throw new HttpError(400, "Unsupported file type");
}

function extractPdf(data: Buffer, settings: Settings): RawChunk[] {
  const doc = mupdf.Document.openDocument(data, "application/pdf");
  const chunks: RawChunk[] = [];
  const totalPages = doc.countPages();
  for (let i = 0; i < totalPages; i++) {
    const page = doc.loadPage(i);
    const jsonText = page.toStructuredText("preserve-whitespace").asJSON();
    const st = JSON.parse(jsonText) as {
      blocks?: Array<{ type?: string; lines?: Array<{ text?: string }> }>;
    };
    let text = (st.blocks ?? [])
      .map((b) => (b.lines ?? []).map((l) => l.text ?? "").join("\n"))
      .join("\n");

    // Clean up OCR artifacts where a currency block is parsed as 'I'
    text = text.replace(/(?<![A-Za-z])I(\d{1,3}(?:,\d{2,3})*(?:\.\d+)?)/g, "$1");

    const pageChunks = splitText(text, settings.chunkSize, settings.chunkOverlap, i + 1, null);
    for (const item of pageChunks) {
      item.chunk_index = chunks.length;
      chunks.push(item);
    }
  }
  return chunks;
}

function collectTextNodes(node: unknown, out: string[]): void {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const item of node) collectTextNodes(item, out);
    return;
  }
  if (typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  for (const [key, val] of Object.entries(obj)) {
    if (key === "w:t") {
      if (typeof val === "string") {
        out.push(val);
      } else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === "string") out.push(item);
          else if (item && typeof item === "object" && "#text" in item) {
            out.push(String((item as Record<string, unknown>)["#text"] ?? ""));
          }
        }
      } else if (val && typeof val === "object" && "#text" in val) {
        out.push(String((val as Record<string, unknown>)["#text"] ?? ""));
      }
    } else if (key === "w:tab") {
      out.push("\t");
    } else if (key === "w:br" || key === "w:cr") {
      out.push("\n");
    } else if (key !== "@_w:val" && !key.startsWith("@_")) {
      collectTextNodes(val, out);
    }
  }
}

async function extractDocx(data: Buffer, settings: Settings): Promise<RawChunk[]> {
  const zip = await JSZip.loadAsync(data);
  const docEntry = zip.file("word/document.xml");
  if (!docEntry) {
    throw new HttpError(400, "Invalid DOCX document");
  }
  const docXml = await docEntry.async("string");
  const stylesEntry = zip.file("word/styles.xml");
  const stylesXml = stylesEntry ? await stylesEntry.async("string") : null;

  const attrParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });
  const styleMap = new Map<string, string>();
  if (stylesXml) {
    const sObj = attrParser.parse(stylesXml) as Record<string, unknown>;
    const stylesRoot = sObj["w:styles"] as Record<string, unknown> | undefined;
    const rawStyles = stylesRoot?.["w:style"];
    const styleArr = Array.isArray(rawStyles) ? rawStyles : rawStyles ? [rawStyles] : [];
    for (const s of styleArr) {
      if (s && typeof s === "object") {
        const rec = s as Record<string, unknown>;
        const id = rec["@_w:styleId"];
        const nameObj = rec["w:name"] as Record<string, unknown> | undefined;
        const name = nameObj?.["@_w:val"];
        if (typeof id === "string" && typeof name === "string") {
          styleMap.set(id, name);
        }
      }
    }
  }

  const orderParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    preserveOrder: true,
    trimValues: false,
  });
  const docParsed = orderParser.parse(docXml) as Array<Record<string, unknown>>;

  const paragraphs: Array<{ style: string; text: string }> = [];
  const docNode = docParsed.find((n) => "w:document" in n);
  const bodyChildren = ((docNode?.["w:document"] as Array<Record<string, unknown>> | undefined) ?? [])
    .find((n) => "w:body" in n)?.["w:body"] as Array<Record<string, unknown>> | undefined;

  for (const child of bodyChildren ?? []) {
    if (!("w:p" in child)) continue;
    const pContent = child["w:p"] as Array<Record<string, unknown>>;
    let styleId = "";
    const pPrNode = pContent.find((n) => "w:pPr" in n);
    if (pPrNode) {
      const pPrArr = pPrNode["w:pPr"] as Array<Record<string, unknown>>;
      const pStyleNode = pPrArr.find((n) => "w:pStyle" in n);
      const attrs = pStyleNode?.[":@"] as Record<string, unknown> | undefined;
      if (attrs && typeof attrs["@_w:val"] === "string") {
        styleId = attrs["@_w:val"];
      }
    }
    const textParts: string[] = [];
    for (const item of pContent) {
      if ("w:pPr" in item) continue;
      collectOrderedRuns(item, textParts);
    }
    const text = textParts.join("").trim();
    if (!text) continue;
    const styleName = styleMap.get(styleId) || styleId || "";
    paragraphs.push({ style: styleName, text });
  }

  let parts: string[] = [];
  let currentHeading: string | null = null;
  const chunks: RawChunk[] = [];

  for (const para of paragraphs) {
    if (para.style.toLowerCase().startsWith("heading")) {
      if (parts.length > 0) {
        for (const item of splitText(
          parts.join("\n"),
          settings.chunkSize,
          settings.chunkOverlap,
          null,
          currentHeading,
        )) {
          item.chunk_index = chunks.length;
          chunks.push(item);
        }
        parts = [];
      }
      currentHeading = para.text;
    }
    parts.push(para.text);
  }

  if (parts.length > 0) {
    for (const item of splitText(
      parts.join("\n"),
      settings.chunkSize,
      settings.chunkOverlap,
      null,
      currentHeading,
    )) {
      item.chunk_index = chunks.length;
      chunks.push(item);
    }
  }

  return chunks;
}

function collectOrderedRuns(node: unknown, out: string[]): void {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const item of node) collectOrderedRuns(item, out);
    return;
  }
  if (typeof node !== "object") return;
  const rec = node as Record<string, unknown>;
  if ("#text" in rec) {
    out.push(String(rec["#text"] ?? ""));
    return;
  }
  for (const [key, val] of Object.entries(rec)) {
    if (key === ":@") continue;
    if (key === "w:tab") {
      out.push("\t");
    } else if (key === "w:br" || key === "w:cr") {
      out.push("\n");
    } else {
      collectOrderedRuns(val, out);
    }
  }
}

function extractCsv(data: Buffer): RawChunk[] {
  const records = parseCsv(data, {
    skip_empty_lines: false,
    relax_column_count: true,
  }) as string[][];
  if (records.length === 0) return [];
  const headers = records[0].map((c) => (c ?? "").toString());
  const rows = records.slice(1).map((r) => headers.map((_, idx) => (r[idx] ?? "").toString()));
  return splitTabularRows(headers, rows, "csv");
}

function cellToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === "object") {
    if ("richText" in val && Array.isArray(val.richText)) {
      return val.richText.map((rt) => rt.text).join("");
    }
    if ("text" in val && typeof val.text === "string") {
      return val.text;
    }
    if ("result" in val) {
      return cellToString(val.result as ExcelJS.CellValue);
    }
  }
  return String(val);
}

async function extractXlsx(data: Buffer): Promise<RawChunk[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data as unknown as ArrayBuffer);
  const chunks: RawChunk[] = [];
  for (const sheet of workbook.worksheets) {
    const rawRows: string[][] = [];
    let maxCols = 0;
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const vals: string[] = [];
      const count = row.cellCount;
      if (count > maxCols) maxCols = count;
      for (let c = 1; c <= row.actualCellCount || c <= count; c++) {
        const cell = row.getCell(c);
        vals.push(cellToString(cell.value));
      }
      rawRows.push(vals);
    });
    if (rawRows.length === 0) continue;
    const headers = rawRows[0].map((h, i) => h || `Column_${i + 1}`);
    const colCount = Math.max(headers.length, maxCols);
    while (headers.length < colCount) headers.push(`Column_${headers.length + 1}`);
    const dataRows = rawRows
      .slice(1)
      .map((r) => headers.map((_, idx) => (r[idx] ?? "").toString()));
    for (const item of splitTabularRows(headers, dataRows, sheet.name)) {
      item.chunk_index = chunks.length;
      chunks.push(item);
    }
  }
  return chunks;
}

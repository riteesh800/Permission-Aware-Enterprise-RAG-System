import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DocumentRow } from "../authorization/service.js";
import type { Settings } from "../config.js";
import { getSettings } from "../config.js";
import type { DatabaseClient } from "../database.js";
import { type EmbeddingProvider, buildEmbeddingProvider } from "../embeddings/provider.js";
import { IngestionStatus } from "../models/enums.js";
import { type DocumentChunkRow, SqlVectorStore } from "../retrieval/vectorStore.js";
import {
  MalwareScanner,
  extractChunks,
  sanitizeFilename,
  sha256Bytes,
  storageName,
  validateUpload,
} from "./files.js";

export interface AclInput {
  principal_type: string;
  principal_id?: string | null;
  permission?: string;
  department_scoped?: boolean;
}

export interface StoreAndIngestInput {
  filename: string;
  contentType: string | null;
  data: Buffer;
  title: string;
  documentType: string;
  ownerUserId: string | null;
  departmentId: string | null;
  acls: AclInput[];
  tenantId?: string | null;
}

export class IngestionService {
  private readonly settings: Settings;
  private readonly embeddings: EmbeddingProvider;
  private readonly vectors: SqlVectorStore;
  private readonly scanner: MalwareScanner;

  constructor(
    private readonly db: DatabaseClient,
    settings?: Settings,
    embeddings?: EmbeddingProvider,
  ) {
    this.settings = settings ?? getSettings();
    this.embeddings = embeddings ?? buildEmbeddingProvider(this.settings);
    this.vectors = new SqlVectorStore(db);
    this.scanner = new MalwareScanner();
  }

  async storeAndIngest(input: StoreAndIngestInput): Promise<DocumentRow> {
    const ext = validateUpload(
      input.filename,
      input.contentType,
      input.data.length,
      this.settings,
    );
    this.scanner.scan(input.data, input.filename);
    const checksum = sha256Bytes(input.data);
    fs.mkdirSync(this.settings.storagePath, { recursive: true });
    const stored = storageName(ext);
    const dest = path.join(this.settings.storagePath, stored);
    fs.writeFileSync(dest, input.data);

    let tenantId = input.tenantId ?? null;
    if (tenantId === null && input.ownerUserId) {
      const owner = await this.db.queryOne<{ tenant_id: string | null }>(
        "SELECT tenant_id FROM users WHERE id = ?",
        [input.ownerUserId],
      );
      if (owner?.tenant_id) {
        tenantId = owner.tenant_id;
      }
    }

    const docId = crypto.randomUUID();
    const externalId = crypto.randomUUID().replace(/-/g, "");
    const safeFilename = sanitizeFilename(input.filename);
    const title = input.title || safeFilename;
    const documentType = input.documentType || ext.replace(/^\./, "");
    const now = this.db.formatDateParam(new Date());

    await this.db.execute(
      `INSERT INTO documents (
        id, external_id, filename, title, document_type, tenant_id,
        owner_user_id, department_id, classification, storage_path, checksum,
        version, permission_version, ingestion_status, is_searchable, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'UNCLASSIFIED', ?, ?, 1, 1, ?, ?, ?, ?)`,
      [
        docId,
        externalId,
        safeFilename,
        title,
        documentType,
        tenantId,
        input.ownerUserId,
        input.departmentId,
        stored,
        checksum,
        IngestionStatus.PROCESSING,
        false,
        now,
        now,
      ],
    );

    for (const acl of input.acls) {
      await this.db.execute(
        `INSERT INTO document_acl (
          id, document_id, principal_type, principal_id, permission, department_scoped, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          docId,
          acl.principal_type,
          acl.principal_id ?? null,
          acl.permission ?? "READ",
          Boolean(acl.department_scoped ?? false),
          now,
        ],
      );
    }

    const doc = await this.db.queryOne<DocumentRow>("SELECT * FROM documents WHERE id = ?", [docId]);
    if (!doc) {
      throw new Error("Document creation failed");
    }
    return this.ingestDocument(doc, input.data, ext);
  }

  async ingestDocument(
    document: DocumentRow,
    dataArg: Buffer | null = null,
    extArg: string | null = null,
  ): Promise<DocumentRow> {
    const startNow = this.db.formatDateParam(new Date());
    await this.db.execute(
      "UPDATE documents SET ingestion_status = ?, is_searchable = ?, updated_at = ? WHERE id = ?",
      [IngestionStatus.PROCESSING, false, startNow, document.id],
    );

    try {
      const data =
        dataArg ?? fs.readFileSync(path.join(this.settings.storagePath, document.storage_path));
      const ext =
        extArg ||
        path.extname(document.filename).toLowerCase() ||
        path.extname(document.storage_path).toLowerCase();

      const rawChunks = await extractChunks(data, ext, this.settings);
      await this.vectors.deleteDocumentChunks(document.id);

      const records: DocumentChunkRow[] = [];
      const texts: string[] = [];
      const chunkNow = this.db.formatDateParam(new Date());

      for (const raw of rawChunks) {
        const chunkId = crypto.randomUUID();
        await this.db.execute(
          `INSERT INTO document_chunks (
            id, document_id, chunk_index, content, section_title, page_number, source_location, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            chunkId,
            document.id,
            raw.chunk_index,
            raw.content,
            raw.section_title,
            raw.page_number,
            raw.source_location,
            chunkNow,
          ],
        );
        records.push({
          id: chunkId,
          document_id: document.id,
          chunk_index: raw.chunk_index,
          content: raw.content,
          section_title: raw.section_title,
          page_number: raw.page_number,
          source_location: raw.source_location,
          embedding_json: null,
        });
        texts.push(raw.content);
      }

      if (texts.length > 0) {
        const embeddings = await this.embeddings.embedTexts(texts);
        await this.vectors.upsertChunks(records, embeddings);
      }

      const endNow = this.db.formatDateParam(new Date());
      await this.db.execute(
        `UPDATE documents
         SET ingestion_status = ?, is_searchable = ?, ingestion_error = NULL,
             version = version + 1, updated_at = ?
         WHERE id = ?`,
        [IngestionStatus.COMPLETED, true, endNow, document.id],
      );
    } catch {
      const errNow = this.db.formatDateParam(new Date());
      await this.db.execute(
        `UPDATE documents
         SET ingestion_status = ?, is_searchable = ?, ingestion_error = ?, updated_at = ?
         WHERE id = ?`,
        [IngestionStatus.FAILED, false, "Ingestion failed", errNow, document.id],
      );
    }

    const updated = await this.db.queryOne<DocumentRow>("SELECT * FROM documents WHERE id = ?", [
      document.id,
    ]);
    return updated ?? document;
  }

  async reindex(document: DocumentRow): Promise<DocumentRow> {
    const filePath = path.join(this.settings.storagePath, document.storage_path);
    const data = fs.readFileSync(filePath);
    const ext =
      path.extname(document.filename).toLowerCase() ||
      path.extname(document.storage_path).toLowerCase();
    return this.ingestDocument(document, data, ext);
  }

  async deleteDocument(document: DocumentRow): Promise<void> {
    await this.vectors.deleteDocumentChunks(document.id);
    await this.db.execute("DELETE FROM document_acl WHERE document_id = ?", [document.id]);
    await this.db.execute("DELETE FROM documents WHERE id = ?", [document.id]);
  }
}

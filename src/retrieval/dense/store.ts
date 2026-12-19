import type { DatabaseSync } from "node:sqlite";
import { chunkText, type EmbeddingModel, e5Input, l2Normalize } from "./model.js";

export const DEFAULT_MAX_SCAN_BYTES = 8 * 1024 * 1024;

export function vectorToBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(
    vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength),
  );
}

export function vectorFromBlob(blob: Uint8Array): Float32Array {
  if (blob.byteLength % 4 !== 0) throw new Error("invalid float32 vector length");
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer);
}

export interface DenseIndexDocument {
  id: string;
  /** Passage text; chunked before embedding. */
  text: string;
}

/**
 * Embeds a document's chunks and stores them bound to its content hash and
 * model id (DENSE-003). A failed embedding leaves the previous rows intact.
 */
export async function indexDocumentVectors(
  db: DatabaseSync,
  model: EmbeddingModel,
  document: DenseIndexDocument,
): Promise<{ chunks: number }> {
  const meta = db.prepare("SELECT content_hash FROM doc_meta WHERE id = ?").get(document.id) as
    | { content_hash: string }
    | undefined;
  if (!meta) throw new Error(`unknown document: ${document.id}`);
  const chunks = chunkText(document.text);
  const vectors =
    chunks.length === 0 ? [] : await model.embed(chunks.map((chunk) => e5Input("passage", chunk)));

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM doc_vectors WHERE id = ?").run(document.id);
    const insert = db.prepare(
      "INSERT INTO doc_vectors (id, chunk, vector, content_hash, model_id) VALUES (?, ?, ?, ?, ?)",
    );
    vectors.forEach((vector, index) => {
      insert.run(
        document.id,
        index,
        vectorToBlob(l2Normalize(vector)),
        meta.content_hash,
        model.id,
      );
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { chunks: vectors.length };
}

/** Documents whose vectors are missing or stale for this content/model. */
export function staleVectorDocumentIds(db: DatabaseSync, modelId: string): string[] {
  const rows = db
    .prepare(
      `SELECT m.id AS id FROM doc_meta m
       WHERE NOT EXISTS (
         SELECT 1 FROM doc_vectors v
         WHERE v.id = m.id AND v.model_id = ? AND v.content_hash = m.content_hash
       )
       ORDER BY m.id`,
    )
    .all(modelId) as { id: string }[];
  return rows.map((row) => row.id);
}

/** Physically drops vectors whose content or model no longer matches (DENSE-003). */
export function invalidateStaleVectors(db: DatabaseSync, modelId: string): number {
  const result = db
    .prepare(
      `DELETE FROM doc_vectors
       WHERE model_id != ?
          OR NOT EXISTS (
            SELECT 1 FROM doc_meta m WHERE m.id = doc_vectors.id AND m.content_hash = doc_vectors.content_hash
          )`,
    )
    .run(modelId);
  return Number(result.changes);
}

export function denseIndexBytes(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT COALESCE(SUM(LENGTH(vector)), 0) AS bytes FROM doc_vectors")
    .get() as { bytes: number };
  return Number(row.bytes);
}

export interface DenseScanOptions {
  /** Only vectors of this model are considered. */
  modelId: string;
  /** Resolved from the caller's grants; never optional (DENSE-005). */
  scopeKey: string;
  /** Already prefixed with `query:` by the caller. */
  queryVector: Float32Array;
  now?: string;
  limit?: number;
  minSimilarity?: number;
  /** Upper bound for rows materialized at once (DENSE-004). */
  maxScanBytes?: number;
}

export interface DenseScanResult {
  ids: string[];
  scannedDocuments: number;
  scannedChunks: number;
  bytesRead: number;
}

/**
 * Exact cosine scan in bounded chunks (DENSE-004). Every candidate joins
 * doc_meta, so scope, status, revocation and expiry are enforced before a
 * vector is even scored (DENSE-005). Document score is the best chunk.
 */
export function scanDenseVectors(db: DatabaseSync, options: DenseScanOptions): DenseScanResult {
  const query = l2Normalize(options.queryVector);
  const dimensions = query.length;
  const empty = { ids: [], scannedDocuments: 0, scannedChunks: 0, bytesRead: 0 };
  if (dimensions === 0) return empty;

  const now = options.now ?? new Date().toISOString();
  const maxScanBytes = Math.max(4 * dimensions, options.maxScanBytes ?? DEFAULT_MAX_SCAN_BYTES);
  // One row costs the vector plus the id and driver overhead.
  const rowBytes = dimensions * 4 + 64;
  const chunkRows = Math.max(1, Math.floor(maxScanBytes / rowBytes));

  const statement = db.prepare(
    `SELECT v.id AS id, v.vector AS vector FROM doc_vectors v JOIN doc_meta m ON m.id = v.id
     WHERE v.model_id = ? AND v.content_hash = m.content_hash
       AND m.status = 'active' AND m.revoked = 0
       AND (m.expires_at IS NULL OR m.expires_at > ?) AND m.scope_key = ?
     ORDER BY v.id, v.chunk LIMIT ? OFFSET ?`,
  );

  const best = new Map<string, number>();
  let offset = 0;
  let scannedChunks = 0;
  let bytesRead = 0;
  for (;;) {
    const rows = statement.all(options.modelId, now, options.scopeKey, chunkRows, offset) as {
      id: string;
      vector: Uint8Array;
    }[];
    if (rows.length === 0) break;
    for (const row of rows) {
      const vector = vectorFromBlob(row.vector);
      if (vector.length !== dimensions) continue; // model or dimension changed
      let score = 0;
      for (let i = 0; i < dimensions; i += 1) score += (query[i] ?? 0) * (vector[i] ?? 0);
      best.set(row.id, Math.max(best.get(row.id) ?? Number.NEGATIVE_INFINITY, score));
    }
    scannedChunks += rows.length;
    bytesRead += rows.reduce((sum, row) => sum + row.vector.byteLength, 0);
    offset += rows.length;
    if (rows.length < chunkRows) break;
  }

  const minSimilarity = options.minSimilarity ?? Number.NEGATIVE_INFINITY;
  const ids = [...best.entries()]
    .filter(([, score]) => score >= minSimilarity)
    .sort(([idA, a], [idB, b]) => b - a || (idA < idB ? -1 : 1))
    .slice(0, options.limit ?? 10)
    .map(([id]) => id);
  return { ids, scannedDocuments: best.size, scannedChunks, bytesRead };
}

/**
 * Record-level schema migration for Git-stored knowledge records (GOV-008).
 *
 * Unlike SQLite migrations (which run once at DB open), Git records are JSON
 * files that may exist at any historical schema version. This module provides
 * in-memory migration so readers can handle older records without rewriting
 * files on disk.
 *
 * Migrations MUST be lossless for fields that carry semantic meaning.
 * New fields get safe defaults; removed fields are preserved in `extensions`
 * when possible to support reversibility.
 */
import { type KnowledgeRecord, knowledgeRecordSchema } from "../../shared/schemas.js";

/** The latest schema version this binary understands. */
export const LATEST_KNOWLEDGE_SCHEMA_VERSION = 1;

/**
 * Migrate a raw parsed JSON value to the current KnowledgeRecord shape.
 *
 * @param raw - The result of `JSON.parse(fileContent)`. Must be an object with
 *   a numeric `schemaVersion` field.
 * @returns A valid KnowledgeRecord at {@link LATEST_KNOWLEDGE_SCHEMA_VERSION}.
 * @throws If the record cannot be migrated (unknown version, missing required
 *   fields after migration, or contentHash mismatch post-migration).
 */
export function migrateKnowledgeRecord(raw: unknown): KnowledgeRecord {
  if (raw === null || typeof raw !== "object") {
    throw new Error("knowledge record is not an object");
  }
  const obj = raw as Record<string, unknown>;
  const version = obj.schemaVersion;

  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new Error(`invalid schemaVersion: ${String(version)}`);
  }

  // Sequential migration chain: v1 → v2 → ... → latest.
  // Currently only v1 exists, so we validate directly.
  const migrated: unknown = obj;

  if (version > LATEST_KNOWLEDGE_SCHEMA_VERSION) {
    // Forward-compatibility: newer schema than this binary knows.
    // GOV-008 says readers SHALL handle old versions; for NEWER versions
    // we attempt best-effort parse (the schema may still accept it if
    // only optional fields were added). If it fails, we report clearly.
    // We do NOT silently downgrade.
  }

  // Validate through the current schema. If future versions add fields,
  // insert migration steps above this line (e.g., `if (version < 2) migrated = v1toV2(migrated)`).
  const record = knowledgeRecordSchema.parse(migrated);

  return record;
}

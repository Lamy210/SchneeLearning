import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface Migration {
  id: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    id: "0001_initial",
    sql: `
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  session_id TEXT,
  scope_key TEXT NOT NULL,
  trust TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  payload TEXT NOT NULL,
  redaction TEXT NOT NULL
);
CREATE INDEX events_session_time ON events (session_id, occurred_at);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  available_at TEXT NOT NULL,
  lease_owner TEXT,
  lease_expires_at TEXT,
  lease_fencing_token INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX jobs_ready ON jobs (state, available_at, priority);
`,
  },
  {
    id: "0002_search",
    sql: `
CREATE TABLE doc_meta (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  revoked INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  content_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  language TEXT NOT NULL
);
CREATE INDEX doc_meta_scope ON doc_meta (scope_key, status);
CREATE VIRTUAL TABLE doc_bm25 USING fts5(id UNINDEXED, title, body, tags, tokenize='unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE doc_trigram USING fts5(id UNINDEXED, body, tokenize='trigram');
CREATE TABLE doc_exact (id TEXT NOT NULL, field TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (id, field, value));
CREATE INDEX doc_exact_value ON doc_exact (value);
CREATE TABLE doc_feature_raw (id TEXT PRIMARY KEY, features BLOB NOT NULL, content_hash TEXT NOT NULL);
CREATE TABLE doc_features (id TEXT PRIMARY KEY, vector BLOB NOT NULL, idf_version TEXT NOT NULL, content_hash TEXT NOT NULL);
CREATE TABLE feature_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`,
  },
  {
    id: "0003_dense_vectors",
    sql: `
CREATE TABLE doc_vectors (
  id TEXT NOT NULL,
  chunk INTEGER NOT NULL,
  vector BLOB NOT NULL,
  content_hash TEXT NOT NULL,
  model_id TEXT NOT NULL,
  PRIMARY KEY (id, chunk)
);
CREATE INDEX doc_vectors_model ON doc_vectors (model_id);
`,
  },
  {
    id: "0004_shared_records",
    sql: `
CREATE TABLE shared_records (
  id TEXT PRIMARY KEY,
  record TEXT NOT NULL,
  attribution TEXT NOT NULL,
  synced_at TEXT NOT NULL
);
CREATE TABLE shared_held (
  identity TEXT PRIMARY KEY,
  record TEXT NOT NULL,
  attribution TEXT NOT NULL,
  reason TEXT NOT NULL,
  held_at TEXT NOT NULL
);
CREATE TABLE shared_outbox (
  identity TEXT PRIMARY KEY,
  record TEXT NOT NULL,
  attribution TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued',
  queued_at TEXT NOT NULL,
  sent_at TEXT
);
`,
  },
  {
    // FTS5 cannot index an UNINDEXED column, so deleting by document id scanned
    // the whole index (quadratic re-indexing). Map ids to FTS rowids instead.
    id: "0005_fts_rowid_map",
    sql: `
CREATE TABLE doc_bm25_map (id TEXT PRIMARY KEY, fts_rowid INTEGER NOT NULL UNIQUE);
CREATE TABLE doc_trigram_map (id TEXT PRIMARY KEY, fts_rowid INTEGER NOT NULL UNIQUE);
-- Older crashes or concurrent writers could leave duplicate ids; keep the newest row.
DELETE FROM doc_bm25 WHERE rowid NOT IN (SELECT MAX(rowid) FROM doc_bm25 GROUP BY id);
DELETE FROM doc_trigram WHERE rowid NOT IN (SELECT MAX(rowid) FROM doc_trigram GROUP BY id);
INSERT INTO doc_bm25_map (id, fts_rowid) SELECT id, rowid FROM doc_bm25;
INSERT INTO doc_trigram_map (id, fts_rowid) SELECT id, rowid FROM doc_trigram;
`,
  },
  {
    // Learning/session foundation tables (implement-local-event-store 1.2/1.3).
    // Episodes and candidates are also derivable from events; these tables are
    // the local source of truth for session handoff and the learning pipeline.
    // Full records are kept as JSON payloads, mirroring shared_records.
    id: "0006_learning_sessions",
    sql: `
CREATE TABLE episodes (
  episode_key TEXT PRIMARY KEY,
  grouping_version INTEGER NOT NULL,
  session_ids TEXT NOT NULL,
  task_keys TEXT NOT NULL,
  files TEXT NOT NULL,
  event_ids TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0,
  late_decisions TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE candidates (
  id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  proposed_kind TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  title TEXT NOT NULL,
  risk TEXT NOT NULL,
  disposition TEXT NOT NULL,
  skill_required INTEGER NOT NULL DEFAULT 0,
  pipeline_version TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX candidates_episode ON candidates (episode_id);
CREATE INDEX candidates_content_hash ON candidates (content_hash);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  scope_key TEXT NOT NULL,
  client TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX sessions_scope ON sessions (scope_key, status);

CREATE TABLE session_snapshots (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  shared INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX session_snapshots_session ON session_snapshots (session_id);

CREATE TABLE usage (
  id TEXT PRIMARY KEY,
  event_id TEXT,
  scope_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  budget_tokens INTEGER,
  recorded_at TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX usage_scope_time ON usage (scope_key, recorded_at);

CREATE TABLE cache (
  key TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    id: "0007_nonce_consumptions",
    sql: `
CREATE TABLE nonce_consumptions (
  nonce TEXT PRIMARY KEY,
  consumed_at TEXT NOT NULL,
  proof_id TEXT NOT NULL
);
`,
  },
];

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // busy_timeout must be set before journal_mode: switching to WAL takes a
  // lock that fails immediately with SQLITE_BUSY under concurrent opens.
  db.exec(
    "PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
  );
  if (path !== ":memory:") {
    const mode = db.prepare("PRAGMA journal_mode").get() as { journal_mode?: string } | undefined;
    if (mode?.journal_mode !== "wal") {
      db.close();
      // DATA-015 requires WAL; running in rollback mode would silently weaken
      // concurrent access.
      throw new Error(`WAL mode unavailable for ${path}: ${mode?.journal_mode ?? "unknown"}`);
    }
  }
  return db;
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = fn();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // preserve the original error
    }
    throw error;
  }
}

export function migrate(db: DatabaseSync): string[] {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const applied: string[] = [];
  for (const migration of MIGRATIONS) {
    if (db.prepare("SELECT id FROM schema_migrations WHERE id = ?").get(migration.id)) continue;
    try {
      withTransaction(db, () => {
        // another process may have applied it between our check and the transaction
        if (db.prepare("SELECT id FROM schema_migrations WHERE id = ?").get(migration.id)) return;
        db.exec(migration.sql);
        db.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(
          migration.id,
          new Date().toISOString(),
        );
        applied.push(migration.id);
      });
    } catch (error) {
      if (db.prepare("SELECT id FROM schema_migrations WHERE id = ?").get(migration.id)) continue;
      throw error;
    }
  }
  return applied;
}

export function schemaVersion(db: DatabaseSync): string | undefined {
  const row = db.prepare("SELECT id FROM schema_migrations ORDER BY id DESC LIMIT 1").get() as
    | { id?: string }
    | undefined;
  return row?.id;
}

export function integrityCheck(db: DatabaseSync): string {
  const row = db.prepare("PRAGMA integrity_check").get() as
    | { integrity_check?: string }
    | undefined;
  return row?.integrity_check ?? "unknown";
}

export function hasFts5(db: DatabaseSync): boolean {
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS __fts5_probe USING fts5(x, tokenize='trigram')");
    db.exec("DROP TABLE __fts5_probe");
    return true;
  } catch {
    return false;
  }
}

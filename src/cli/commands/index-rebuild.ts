import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { type SyncResult, syncGitKnowledgeToIndex } from "../../memory/git/sync.js";
import { migrate, openDatabase, withTransaction } from "../../memory/local/db.js";
import { localDatabasePath } from "../../memory/local/paths.js";
import { SearchEngine } from "../../retrieval/engine.js";
import { loadConfig } from "../../shared/config.js";
import { repositoryScopeKey } from "../../shared/scope.js";

export interface IndexRebuildOptions {
  cwd: string;
  /** Rebuild every scope, not just the repository scope. */
  all?: boolean;
  scopeKey?: string;
}

export interface IndexRebuildResult extends SyncResult {
  cleared: number;
}

const SEARCH_TABLES = [
  "doc_bm25",
  "doc_trigram",
  "doc_exact",
  "doc_feature_raw",
  "doc_features",
] as const;

/** Drops the search index rows of a scope (or all scopes) before a rebuild. */
export function clearSearchIndex(db: DatabaseSync, scopeKey?: string): number {
  const ids =
    scopeKey === undefined
      ? undefined
      : (
          db.prepare("SELECT id FROM doc_meta WHERE scope_key = ?").all(scopeKey) as {
            id: string;
          }[]
        ).map((row) => row.id);
  if (ids !== undefined && ids.length === 0) return 0;
  const remove = db.prepare("DELETE FROM doc_bm25 WHERE rowid = ?");
  const removeTrigram = db.prepare("DELETE FROM doc_trigram WHERE rowid = ?");
  const mapRows =
    ids === undefined
      ? (db.prepare("SELECT id, fts_rowid FROM doc_bm25_map").all() as {
          id: string;
          fts_rowid: number;
        }[])
      : (db
          .prepare(
            `SELECT id, fts_rowid FROM doc_bm25_map WHERE id IN (${ids.map(() => "?").join(",")})`,
          )
          .all(...ids) as { id: string; fts_rowid: number }[]);
  const trigramRows =
    ids === undefined
      ? (db.prepare("SELECT id, fts_rowid FROM doc_trigram_map").all() as {
          id: string;
          fts_rowid: number;
        }[])
      : (db
          .prepare(
            `SELECT id, fts_rowid FROM doc_trigram_map WHERE id IN (${ids.map(() => "?").join(",")})`,
          )
          .all(...ids) as { id: string; fts_rowid: number }[]);
  const scopeClause = ids === undefined ? "" : ` WHERE id IN (${ids.map(() => "?").join(",")})`;
  const params = ids ?? [];
  // Dense vectors stay keyed by id: stale ones are dropped on the next sync.
  return withTransaction(db, () => {
    for (const row of mapRows) remove.run(row.fts_rowid);
    for (const row of trigramRows) removeTrigram.run(row.fts_rowid);
    db.prepare(`DELETE FROM doc_bm25_map${scopeClause}`).run(...params);
    db.prepare(`DELETE FROM doc_trigram_map${scopeClause}`).run(...params);
    for (const table of SEARCH_TABLES.slice(2)) {
      db.prepare(`DELETE FROM ${table}${scopeClause}`).run(...params);
    }
    return Number(db.prepare(`DELETE FROM doc_meta${scopeClause}`).run(...params).changes);
  });
}

/**
 * Rebuilds the search index from Git records: clears the scope (or all
 * scopes) and re-syncs every record, so a corrupted or partial index is
 * replaced by the source of truth (SRCH-013).
 */
export function runIndexRebuild(options: IndexRebuildOptions): IndexRebuildResult {
  const databasePath = localDatabasePath(options.cwd);
  if (!existsSync(databasePath)) {
    throw new Error(`database not found: ${databasePath} (run schnee init)`);
  }
  const config = loadConfig(options.cwd);
  const scopeKey = options.scopeKey ?? repositoryScopeKey(config);
  if (options.all !== true && scopeKey === undefined) {
    throw new Error("scopeKey required or set organizationId/repositoryId in config");
  }
  const db = openDatabase(databasePath);
  try {
    migrate(db);
    const engine = new SearchEngine(
      db,
      config.retrieval.weights,
      60,
      undefined,
      config.retrieval.bm25ColumnWeights,
    );
    const cleared = clearSearchIndex(db, options.all === true ? undefined : scopeKey);
    const result = syncGitKnowledgeToIndex(db, engine, {
      cwd: options.cwd,
      rebuild: true,
      ...(options.all !== true && scopeKey !== undefined ? { scopeKey } : {}),
    });
    return { ...result, cleared };
  } finally {
    db.close();
  }
}

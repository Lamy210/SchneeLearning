import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { type SyncResult, syncGitKnowledgeToIndex } from "../../memory/git/sync.js";
import { migrate, openDatabase, withTransaction } from "../../memory/local/db.js";
import { localDatabasePath } from "../../memory/local/paths.js";
import { SearchEngine } from "../../retrieval/engine.js";
import { loadTermDictionaryFromCwd } from "../../retrieval/terms.js";
import { loadConfig } from "../../shared/config.js";
import { repositoryScopeKey } from "../../shared/scope.js";

export interface IndexRebuildOptions {
  cwd: string;
  /**
   * Rebuild the whole local index. Rows of scopes that this repository's Git
   * no longer contains are removed, so the index mirrors the configured
   * repository.
   */
  all?: boolean;
  scopeKey?: string;
}

export interface IndexRebuildResult extends SyncResult {
  cleared: number;
}

/** Tables keyed by document id (doc_meta is cleared last). */
const DOC_TABLES = ["doc_exact", "doc_feature_raw", "doc_features"] as const;

/**
 * Drops the search index rows of a scope (or all scopes) in one transaction.
 * FTS rows are deleted by their mapped rowid; rows without a map entry (legacy
 * corruption) are swept globally, even for a scoped clear - a repair that the
 * next sync of the other scope heals. Dense vectors stay keyed by id: they are never
 * returned without doc_meta and a later sync with a configured model
 * invalidates stale ones.
 */
export function clearSearchIndex(db: DatabaseSync, scopeKey?: string): number {
  const where =
    scopeKey === undefined ? "" : " WHERE id IN (SELECT id FROM doc_meta WHERE scope_key = ?)";
  const params = scopeKey === undefined ? [] : [scopeKey];
  return withTransaction(db, () => {
    // Unmapped FTS rows are corruption: sweep them before the mapped ones.
    db.prepare(
      "DELETE FROM doc_bm25 WHERE rowid NOT IN (SELECT fts_rowid FROM doc_bm25_map)",
    ).run();
    db.prepare(
      "DELETE FROM doc_trigram WHERE rowid NOT IN (SELECT fts_rowid FROM doc_trigram_map)",
    ).run();
    db.prepare(
      `DELETE FROM doc_bm25 WHERE rowid IN (SELECT fts_rowid FROM doc_bm25_map${where})`,
    ).run(...params);
    db.prepare(
      `DELETE FROM doc_trigram WHERE rowid IN (SELECT fts_rowid FROM doc_trigram_map${where})`,
    ).run(...params);
    db.prepare(`DELETE FROM doc_bm25_map${where}`).run(...params);
    db.prepare(`DELETE FROM doc_trigram_map${where}`).run(...params);
    for (const table of DOC_TABLES) db.prepare(`DELETE FROM ${table}${where}`).run(...params);
    // feature_meta (IDF) is rewritten by the rebuildFeatures of the re-sync.
    return Number(db.prepare(`DELETE FROM doc_meta${where}`).run(...params).changes);
  });
}

/**
 * Rebuilds the search index from Git records: clears the index and re-syncs
 * every record of the repository scope, so a corrupted, partial or stale index
 * is replaced by the source of truth (SRCH-013). Local events reach Git
 * through the learning pipeline, so Git is the rebuild source.
 */
export function runIndexRebuild(options: IndexRebuildOptions): IndexRebuildResult {
  const databasePath = localDatabasePath(options.cwd);
  if (!existsSync(databasePath)) {
    throw new Error(`database not found: ${databasePath} (run schnee init)`);
  }
  if (options.all === true && options.scopeKey !== undefined) {
    throw new Error("--all and --scope-key are mutually exclusive");
  }
  const config = loadConfig(options.cwd);
  const repoScope = repositoryScopeKey(config);
  const scopeKey = options.scopeKey ?? repoScope;
  if (scopeKey !== undefined) {
    // Only the scope the sync can actually rebuild: the repository scope when
    // configured (the sync filters to it), otherwise the organization.
    const allowed = repoScope ?? config.organizationId;
    if (allowed === undefined || scopeKey !== allowed) {
      throw new Error(`scope ${scopeKey} is not the configured scope (${allowed ?? "none"})`);
    }
  } else if (options.all !== true) {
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
      loadTermDictionaryFromCwd(options.cwd),
    );
    const cleared = clearSearchIndex(db, options.all === true ? undefined : scopeKey);
    const result = syncGitKnowledgeToIndex(db, engine, {
      cwd: options.cwd,
      rebuild: true,
      ...(scopeKey !== undefined ? { scopeKey } : {}),
    });
    return { ...result, cleared };
  } finally {
    db.close();
  }
}

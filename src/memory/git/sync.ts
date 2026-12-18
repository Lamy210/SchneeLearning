import type { DatabaseSync } from "node:sqlite";
import type { SearchEngine } from "../../retrieval/engine.js";
import { loadConfig, scopeKeyOf } from "../../shared/config.js";
import { repositoryScopeKey } from "../../shared/scope.js";
import { listKnowledgeRecordPaths, readKnowledgeRecord, searchIndexStatus } from "./knowledge.js";

export interface SyncOptions {
  cwd: string;
  rebuild?: boolean;
  scopeKey?: string;
}

export interface SyncResult {
  scanned: number;
  indexedActive: number;
  indexedQuarantined: number;
  indexedRevoked: number;
  skipped: number;
  purged: number;
  errors: { path: string; message: string }[];
}

function recordScopeKey(record: ReturnType<typeof readKnowledgeRecord>): string {
  return scopeKeyOf(record.scope);
}

export function syncGitKnowledgeToIndex(
  db: DatabaseSync,
  engine: SearchEngine,
  options: SyncOptions,
): SyncResult {
  const config = loadConfig(options.cwd);
  const repoScope = repositoryScopeKey(config);
  const result: SyncResult = {
    scanned: 0,
    indexedActive: 0,
    indexedQuarantined: 0,
    indexedRevoked: 0,
    skipped: 0,
    purged: 0,
    errors: [],
  };

  const syncedIds = new Set<string>();
  const paths = listKnowledgeRecordPaths(options.cwd);
  for (const path of paths) {
    result.scanned += 1;
    try {
      const record = readKnowledgeRecord(path);
      const scopeKey = recordScopeKey(record);
      if (options.scopeKey && scopeKey !== options.scopeKey) {
        result.skipped += 1;
        continue;
      }
      if (repoScope && scopeKey !== repoScope) {
        result.skipped += 1;
        continue;
      }

      const status = searchIndexStatus(options.cwd, record);
      const indexStatus =
        status === "active" ? "active" : status === "revoked" ? "revoked" : "quarantined";

      engine.upsertDocument({
        id: record.id,
        kind: record.kind,
        scopeKey,
        title: record.title,
        text: record.text.original,
        tags: record.tags,
        status: indexStatus,
        ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
      });
      syncedIds.add(record.id);

      if (indexStatus === "active") result.indexedActive += 1;
      else if (indexStatus === "revoked") result.indexedRevoked += 1;
      else result.indexedQuarantined += 1;
    } catch (error) {
      result.errors.push({
        path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (options.rebuild === true && repoScope) {
    const scopeFilter = options.scopeKey ?? repoScope;
    const indexed = db.prepare("SELECT id FROM doc_meta WHERE scope_key = ?").all(scopeFilter) as {
      id: string;
    }[];
    for (const row of indexed) {
      if (!syncedIds.has(row.id)) {
        engine.removeDocument(row.id);
        result.purged += 1;
      }
    }
  }

  if (options.rebuild === true || result.scanned > 0) {
    engine.rebuildFeatures();
  }

  return result;
}

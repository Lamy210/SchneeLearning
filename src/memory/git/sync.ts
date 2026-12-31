import type { DatabaseSync } from "node:sqlite";
import type { ApprovedUnapplied } from "../../governance/pending.js";
import { listApprovedUnapplied } from "../../governance/pending.js";
import type { SearchEngine } from "../../retrieval/engine.js";
import { loadConfig, scopeKeyOf } from "../../shared/config.js";
import { repositoryScopeKey } from "../../shared/scope.js";
import {
  detectDivergentKnowledgeRecords,
  listKnowledgeRecordPaths,
  readKnowledgeRecord,
  searchIndexStatus,
} from "./knowledge.js";

export interface SyncOptions {
  cwd: string;
  rebuild?: boolean;
  scopeKey?: string;
}

export interface SyncResult {
  scanned: number;
  /** Documents whose content and status were already indexed. */
  unchanged: number;
  /** Documents that were (re)indexed because their content or status changed. */
  changed: number;
  indexedActive: number;
  indexedQuarantined: number;
  indexedRevoked: number;
  skipped: number;
  purged: number;
  /** Approvals exist in the governance chain but no matching knowledge file (GOV-005). */
  approvedUnapplied: ApprovedUnapplied[];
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
    unchanged: 0,
    changed: 0,
    indexedActive: 0,
    indexedQuarantined: 0,
    indexedRevoked: 0,
    skipped: 0,
    purged: 0,
    approvedUnapplied: [],
    errors: [],
  };

  // GOV-002 / Task 3.3: detect divergent records before syncing.
  // Divergent records are excluded from indexing (no auto-resolution).
  const divergent = detectDivergentKnowledgeRecords(options.cwd);
  const divergentIds = new Set<string>();
  for (const conflict of divergent) {
    divergentIds.add(conflict.id);
    result.errors.push({
      path: conflict.paths[0] ?? "",
      message: `divergent knowledge: ${conflict.id} v${conflict.version} has ${conflict.paths.length} conflicting files with ${conflict.distinctHashes} distinct hashes (${conflict.paths.join(", ")})`,
    });
  }

  const syncedIds = new Set<string>();
  const existingContentHashes = new Set<string>();
  const paths = listKnowledgeRecordPaths(options.cwd);
  for (const path of paths) {
    result.scanned += 1;
    try {
      const record = readKnowledgeRecord(path);
      existingContentHashes.add(record.contentHash);
      // GOV-002 / Task 3.3: skip divergent records (no auto-resolution).
      if (divergentIds.has(record.id)) {
        result.skipped += 1;
        continue;
      }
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
      const indexStatus: "active" | "revoked" | "quarantined" =
        status === "active" ? "active" : status === "revoked" ? "revoked" : "quarantined";

      const input = {
        id: record.id,
        kind: record.kind,
        scopeKey,
        title: record.title,
        text: record.text.original,
        tags: record.tags,
        status: indexStatus,
        ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
      };
      syncedIds.add(record.id);
      if (engine.isDocumentCurrent(input)) {
        // Content hash unchanged: keep the index and its IDF untouched.
        result.unchanged += 1;
        continue;
      }
      engine.upsertDocument(input);
      result.changed += 1;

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

  // GOV-005: detect approvals whose knowledge files have not been written yet.
  const targetScope = options.scopeKey ?? repoScope;
  if (targetScope) {
    result.approvedUnapplied = listApprovedUnapplied(
      options.cwd,
      targetScope,
      existingContentHashes,
    );
  }

  // A no-op sync keeps the IDF. After a change the updated document lost its
  // feature row, so the features must be rebuilt (a deviation from
  // search-engine.md §3.3, which asks for a rebuild only on a full rebuild).
  if (options.rebuild === true || result.changed > 0) {
    engine.rebuildFeatures();
  }

  return result;
}

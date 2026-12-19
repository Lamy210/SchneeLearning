import { existsSync, readFileSync } from "node:fs";
import { listKnowledgeRecordPaths, readKnowledgeRecord } from "../memory/git/knowledge.js";
import { approvalRecordPath } from "../memory/git/paths.js";
import { scopeKeyOf } from "../shared/config.js";
import { approvalRecordSchema, type KnowledgeRecord } from "../shared/schemas.js";
import type { SharedKnowledgeCache } from "./cache.js";
import {
  prepareSharedKnowledgeRecord,
  type ShareAttribution,
  type ShareScopePolicy,
} from "./records.js";

export interface SyncSharedFromGitOptions {
  /** Client performing the sync; used when the record has no clientId. */
  client: string;
  policy?: ShareScopePolicy;
  now?: () => string;
}

export interface SyncSharedFromGitResult {
  scanned: number;
  imported: number;
  duplicates: number;
  conflicts: { key: string; reason: string; held: boolean }[];
  skipped: { path: string; reason: string }[];
  errors: { path: string; message: string }[];
}

/** The approver is a person or policy in the approval record, not the knowledge. */
function approverOf(cwd: string, record: KnowledgeRecord): string | undefined {
  if (record.approvalRef === undefined) return undefined;
  const path = approvalRecordPath(cwd, scopeKeyOf(record.scope), record.approvalRef);
  if (!existsSync(path)) return undefined;
  const approval = approvalRecordSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  return approval.approver.principalId;
}

/**
 * Mirrors the Git canonical knowledge records into the local shared cache
 * (SHR-001/002): only the common schema crosses the boundary, attribution
 * comes from the record itself and the scope policy is enforced. Re-running
 * is idempotent.
 */
export function syncSharedKnowledgeFromGit(
  cache: SharedKnowledgeCache,
  cwd: string,
  options: SyncSharedFromGitOptions,
): SyncSharedFromGitResult {
  const result: SyncSharedFromGitResult = {
    scanned: 0,
    imported: 0,
    duplicates: 0,
    conflicts: [],
    skipped: [],
    errors: [],
  };
  for (const path of listKnowledgeRecordPaths(cwd)) {
    result.scanned += 1;
    try {
      const record = readKnowledgeRecord(path);
      const approverId = approverOf(cwd, record);
      const attribution: ShareAttribution = {
        client: record.generatedBy.clientId ?? options.client,
        at: record.updatedAt,
        ...(record.generatedBy.sessionId !== undefined
          ? { sessionId: record.generatedBy.sessionId }
          : {}),
        agentId: record.generatedBy.principalId,
        ...(approverId !== undefined ? { approverId } : {}),
      };
      const prepared = prepareSharedKnowledgeRecord({
        record,
        attribution,
        ...(options.policy ? { policy: options.policy } : {}),
      });
      if (!prepared.ok) {
        result.skipped.push({ path, reason: `${prepared.reason}: ${prepared.detail}` });
        continue;
      }
      const applied = cache.receive([prepared.shared]);
      result.imported += applied.applied.length;
      result.duplicates += applied.duplicates.length;
      result.conflicts.push(...applied.conflicts);
    } catch (error) {
      result.errors.push({
        path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}

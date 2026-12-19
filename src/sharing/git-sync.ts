import { existsSync, readFileSync } from "node:fs";
import { listKnowledgeRecordPaths, readKnowledgeRecord } from "../memory/git/knowledge.js";
import { approvalRecordPath } from "../memory/git/paths.js";
import { scopeKeyOf } from "../shared/config.js";
import { approvalRecordSchema, type KnowledgeRecord } from "../shared/schemas.js";
import type { SharedKnowledgeCache } from "./cache.js";
import {
  prepareSharedKnowledgeRecord,
  type ShareAttribution,
  type SharedRecord,
  type ShareScopePolicy,
} from "./records.js";

export interface SyncSharedFromGitOptions {
  /** Client performing the sync; used when the record has no clientId. */
  client: string;
  /** Sharing is opt-in: only explicitly allowed scopes are mirrored (SHR-003). */
  policy: ShareScopePolicy;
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

/**
 * The approver is a person or policy in the approval record, and only a live,
 * approved approval of exactly this knowledge version counts (SHR-002).
 */
function approverOf(cwd: string, record: KnowledgeRecord, now: string): string | undefined {
  if (record.approvalRef === undefined) return undefined;
  const path = approvalRecordPath(cwd, scopeKeyOf(record.scope), record.approvalRef);
  if (!existsSync(path)) return undefined;
  const approval = approvalRecordSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  if (approval.decision !== "approved") return undefined;
  if (
    approval.subject.type !== "knowledge" ||
    approval.subject.id !== record.id ||
    approval.subject.version !== record.version ||
    approval.subject.contentHash !== record.contentHash
  ) {
    return undefined;
  }
  if (Date.parse(approval.expiresAt) <= Date.parse(now)) return undefined;
  return approval.approver.principalId;
}

/**
 * Mirrors the Git canonical knowledge records into the local shared cache
 * (SHR-001/002/003): only the common schema crosses the boundary, attribution
 * comes from the record itself and the scope policy is enforced. Records are
 * applied as one batch, and re-running is idempotent.
 */
export function syncSharedKnowledgeFromGit(
  cache: SharedKnowledgeCache,
  cwd: string,
  options: SyncSharedFromGitOptions,
): SyncSharedFromGitResult {
  const now = options.now ?? (() => new Date().toISOString());
  const at = now();
  const result: SyncSharedFromGitResult = {
    scanned: 0,
    imported: 0,
    duplicates: 0,
    conflicts: [],
    skipped: [],
    errors: [],
  };
  const prepared: SharedRecord[] = [];
  for (const path of listKnowledgeRecordPaths(cwd)) {
    result.scanned += 1;
    try {
      const record = readKnowledgeRecord(path);
      const approverId = approverOf(cwd, record, at);
      const attribution: ShareAttribution = {
        client: record.generatedBy.clientId ?? options.client,
        at: record.updatedAt,
        ...(record.generatedBy.sessionId !== undefined
          ? { sessionId: record.generatedBy.sessionId }
          : {}),
        agentId: record.generatedBy.principalId,
        ...(approverId !== undefined ? { approverId } : {}),
      };
      const shared = prepareSharedKnowledgeRecord({
        record,
        attribution,
        policy: options.policy,
      });
      if (!shared.ok) {
        result.skipped.push({ path, reason: `${shared.reason}: ${shared.detail}` });
        continue;
      }
      prepared.push(shared.shared);
    } catch (error) {
      result.errors.push({
        path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const applied = cache.receive(prepared);
  result.imported = applied.applied.length;
  result.duplicates = applied.duplicates.length;
  result.conflicts = applied.conflicts;
  for (const refused of applied.refused) {
    result.skipped.push({ path: refused.key, reason: refused.reason });
  }
  return result;
}

import { existsSync, readFileSync } from "node:fs";
import {
  listKnowledgeRecordPaths,
  readKnowledgeRecord,
  searchIndexStatus,
} from "../memory/git/knowledge.js";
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

interface ResolvedApproval {
  approverId: string;
  approverType: "human" | "agent" | "policy";
  approvalEpoch: number;
}

/**
 * The approver is a person or policy in the approval record, and only a live,
 * approved approval of exactly this knowledge version counts (SHR-002).
 */
function approvalOf(
  cwd: string,
  record: KnowledgeRecord,
  now: string,
): ResolvedApproval | undefined {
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
  return {
    approverId: approval.approver.principalId,
    approverType: approval.approver.type,
    approvalEpoch: approval.approvalEpoch,
  };
}

/**
 * D2 leaves the machine only under the human-approval exception
 * (docs/architecture/security-boundaries.md §3.1): the record must be
 * index-active (governance watermark verified, not revoked, approval governed)
 * and the approval itself human, unexpired, epoch-matched and bound to this
 * exact version.
 */
function d2ShareRefusal(
  cwd: string,
  record: KnowledgeRecord,
  approval: ResolvedApproval | undefined,
): string | undefined {
  if (searchIndexStatus(cwd, record) !== "active") return "d2-record-not-active-governed";
  if (approval === undefined) return "d2-without-live-approval";
  if (approval.approverType !== "human") return "d2-approver-not-human";
  if (approval.approvalEpoch !== record.approvalEpoch) return "d2-approval-epoch-mismatch";
  return undefined;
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
      const approval = approvalOf(cwd, record, at);
      if (record.classification === "D2") {
        const refusal = d2ShareRefusal(cwd, record, approval);
        if (refusal !== undefined) {
          result.skipped.push({ path, reason: `classification-refused: ${refusal}` });
          continue;
        }
      }
      const attribution: ShareAttribution = {
        client: record.generatedBy.clientId ?? options.client,
        at: record.updatedAt,
        ...(record.generatedBy.sessionId !== undefined
          ? { sessionId: record.generatedBy.sessionId }
          : {}),
        agentId: record.generatedBy.principalId,
        ...(approval !== undefined ? { approverId: approval.approverId } : {}),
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

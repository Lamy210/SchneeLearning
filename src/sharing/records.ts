import { knowledgeRecordContentHash } from "../memory/git/knowledge.js";
import { scopeKeyOf } from "../shared/config.js";
import { type KnowledgeRecord, knowledgeRecordSchema } from "../shared/schemas.js";
import type { SkillVersionRecord } from "../skill/record.js";
import {
  type ApplyResult,
  applySyncBatch,
  createSyncState,
  OfflineSyncQueue,
  type ResolveConflictOptions,
  type SyncRecord,
  type SyncState,
  syncRecordFromKnowledge,
  validateSyncRecord,
} from "./sync.js";

/** Who produced a shared record and who approved it (SHR-002). */
export interface ShareAttribution {
  /** Generating client, e.g. "claude-code", "opencode", "codex", "paperclip". */
  client: string;
  at: string;
  sessionId?: string;
  agentId?: string;
  approverId?: string;
}

/** Client-independent envelope: common schema plus attribution only (SHR-001). */
export interface SharedRecord {
  schemaVersion: 1;
  record: SyncRecord;
  attribution: ShareAttribution;
}

export interface ShareScopePolicy {
  /** Explicitly shared scopes; personal scopes are excluded by default (SHR-003). */
  allowedScopeKeys?: readonly string[];
  /** Explicit consent for personal scopes; never implied. */
  personalConsent?: boolean;
}

export type ShareScopeRefusal = "session-scope" | "personal-without-consent" | "scope-not-allowed";

export function evaluateShareScopeKey(
  scopeKey: string,
  policy: ShareScopePolicy = {},
): { ok: true } | { ok: false; reason: ShareScopeRefusal } {
  if (scopeKey.startsWith("session__")) return { ok: false, reason: "session-scope" };
  if (scopeKey.startsWith("personal__") && !policy.personalConsent) {
    return { ok: false, reason: "personal-without-consent" };
  }
  if (policy.allowedScopeKeys && !policy.allowedScopeKeys.includes(scopeKey)) {
    return { ok: false, reason: "scope-not-allowed" };
  }
  return { ok: true };
}

export function validateAttribution(
  attribution: ShareAttribution,
  record?: { status?: string; approvalRef?: string | undefined },
): string | undefined {
  if (attribution.client.trim().length === 0) return "attribution client is required";
  if (Number.isNaN(Date.parse(attribution.at))) return "attribution timestamp is invalid";
  if (attribution.sessionId !== undefined && attribution.sessionId.trim().length === 0) {
    return "attribution sessionId is empty";
  }
  if (record?.status === "active" && record.approvalRef && !attribution.approverId) {
    return "an approved record needs its approver in the attribution";
  }
  return undefined;
}

export type ShareClassificationRefusal = "d2-without-human-approval" | "unknown-classification";

/**
 * Defense in depth: D2 may leave the machine only under the human-approval
 * exception (docs/architecture/security-boundaries.md §3.1), so a D2 record
 * needs an approver in its attribution. The approver must be resolved from
 * canonical approval evidence by the caller; `syncSharedKnowledgeFromGit`
 * additionally proves it is human and governed. Unknown classifications are
 * never shared, so a malformed record fails closed.
 */
export function evaluateShareClassification(
  classification: string | undefined,
  attribution: ShareAttribution,
): { ok: true } | { ok: false; reason: ShareClassificationRefusal } {
  if (classification === "D0" || classification === "D1") return { ok: true };
  if (classification !== "D2") return { ok: false, reason: "unknown-classification" };
  if (attribution.approverId === undefined || attribution.approverId.trim().length === 0) {
    return { ok: false, reason: "d2-without-human-approval" };
  }
  return { ok: true };
}

export type PrepareSharedResult =
  | {
      ok: true;
      shared: SharedRecord;
      /** Client-specific fields dropped by the common schema (SHR-001). */
      excludedFields: string[];
      contentHashChanged: boolean;
    }
  | {
      ok: false;
      reason:
        | "invalid-record"
        | "invalid-attribution"
        | "scope-refused"
        | "classification-refused"
        | "payload-refused";
      detail: string;
    };

/**
 * Prepares a knowledge record for cross-client sharing: only the common
 * schema survives, the scope policy is enforced and credentials are refused.
 */
export function prepareSharedKnowledgeRecord(input: {
  record: KnowledgeRecord;
  attribution: ShareAttribution;
  policy?: ShareScopePolicy;
}): PrepareSharedResult {
  const parsed = knowledgeRecordSchema.safeParse(input.record);
  if (!parsed.success) {
    return {
      ok: false,
      reason: "invalid-record",
      detail: parsed.error.issues[0]?.message ?? "schema",
    };
  }
  const excludedFields = Object.keys(input.record).filter((key) => !(key in parsed.data));
  const scope = evaluateShareScopeKey(scopeKeyOf(parsed.data.scope), input.policy);
  if (!scope.ok) return { ok: false, reason: "scope-refused", detail: scope.reason };

  const attributionError = validateAttribution(input.attribution, parsed.data);
  if (attributionError) {
    return { ok: false, reason: "invalid-attribution", detail: attributionError };
  }

  const classification = evaluateShareClassification(parsed.data.classification, input.attribution);
  if (!classification.ok) {
    return { ok: false, reason: "classification-refused", detail: classification.reason };
  }

  const contentHash = knowledgeRecordContentHash(parsed.data);
  const syncRecord = syncRecordFromKnowledge({ ...parsed.data, contentHash });
  const payloadError = validateSyncRecord(syncRecord);
  if (payloadError) return { ok: false, reason: "payload-refused", detail: payloadError };

  return {
    ok: true,
    excludedFields,
    contentHashChanged: contentHash !== input.record.contentHash,
    shared: {
      schemaVersion: 1,
      record: syncRecord,
      attribution: { ...input.attribution },
    },
  };
}

/** Common Skill fields; everything else is client-specific and excluded. */
const SHARED_SKILL_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "lineageId",
  "name",
  "version",
  "status",
  "statusVersion",
  "approvalEpoch",
  "contentHash",
  "manifestDigest",
  "classification",
  "risk",
  "capabilities",
  "scopeKey",
  "appliesWhen",
  "notAppliesWhen",
  "requires",
  "conflictsWith",
  "generatedByPrincipalId",
  "lastReviewerId",
  "history",
]);

export function prepareSharedSkillRecord(input: {
  record: SkillVersionRecord;
  attribution: ShareAttribution;
  policy?: ShareScopePolicy;
}): PrepareSharedResult {
  const excludedFields = Object.keys(input.record).filter((key) => !SHARED_SKILL_FIELDS.has(key));
  const stripped = Object.fromEntries(
    Object.entries(input.record).filter(([key]) => SHARED_SKILL_FIELDS.has(key)),
  ) as unknown as SkillVersionRecord;

  const scope = evaluateShareScopeKey(stripped.scopeKey, input.policy);
  if (!scope.ok) return { ok: false, reason: "scope-refused", detail: scope.reason };
  const attributionError = validateAttribution(input.attribution);
  if (attributionError) {
    return { ok: false, reason: "invalid-attribution", detail: attributionError };
  }

  const classification = evaluateShareClassification(stripped.classification, input.attribution);
  if (!classification.ok) {
    return { ok: false, reason: "classification-refused", detail: classification.reason };
  }

  const updatedAt =
    [...stripped.history]
      .map((entry) => entry.at)
      .sort()
      .at(-1) ?? input.attribution.at;
  const syncRecord: SyncRecord = {
    kind: "skill",
    id: stripped.id,
    version: stripped.version,
    contentHash: stripped.contentHash,
    scopeKey: stripped.scopeKey,
    status: stripped.status,
    trust: "T1",
    updatedAt,
    approvalEpoch: stripped.approvalEpoch,
    payload: stripped,
  };
  const payloadError = validateSyncRecord(syncRecord);
  if (payloadError) return { ok: false, reason: "payload-refused", detail: payloadError };

  return {
    ok: true,
    excludedFields,
    contentHashChanged: false,
    shared: { schemaVersion: 1, record: syncRecord, attribution: { ...input.attribution } },
  };
}

/** Provenance shown next to shared knowledge for audit (SHR-002). */
export function attributionSummary(shared: SharedRecord): {
  id: string;
  client: string;
  at: string;
  sessionId?: string;
  agentId?: string;
  approverId?: string;
} {
  return {
    id: shared.record.id,
    client: shared.attribution.client,
    at: shared.attribution.at,
    ...(shared.attribution.sessionId ? { sessionId: shared.attribution.sessionId } : {}),
    ...(shared.attribution.agentId ? { agentId: shared.attribution.agentId } : {}),
    ...(shared.attribution.approverId ? { approverId: shared.attribution.approverId } : {}),
  };
}

/**
 * Cross-client store: offline changes queue per version (nothing is lost),
 * received batches go through the canonical resolver, and reads enforce
 * scope permissions.
 */
export class SharedKnowledgeStore {
  private readonly state: SyncState = createSyncState();
  private readonly queue = new OfflineSyncQueue();

  constructor(private readonly now: () => string = () => new Date().toISOString()) {}

  /** Offline change: queued, not applied locally yet (SHR-005). */
  stage(shared: SharedRecord): { queued: boolean; reason?: string } {
    return this.queue.enqueue(shared.record);
  }

  pending(): SyncRecord[] {
    return this.queue.pending();
  }

  /** Empties the queue after a successful sync; resending the same batch is a no-op. */
  drain(): SyncRecord[] {
    const records = this.queue.pending();
    this.queue.markSent({
      schemaVersion: 1,
      batchId: `drain_${records.length}`,
      destination: "local",
      sentAt: this.now(),
      records,
    });
    return records;
  }

  /** Applies a received batch idempotently through the canonical resolver (SHR-004). */
  receive(records: readonly SharedRecord[], options: ResolveConflictOptions = {}): ApplyResult {
    return applySyncBatch(
      this.state,
      {
        schemaVersion: 1,
        batchId: `shared_${records.length}`,
        destination: "local",
        sentAt: this.now(),
        records: records.map((shared) => shared.record),
      },
      options,
    );
  }

  records(): SyncRecord[] {
    return [...this.state.records.values()];
  }

  /** Conflicts that could not be resolved; both sides stay here for review. */
  held(): SyncRecord[] {
    return [...this.state.held.values()];
  }

  /** Search-time permission enforcement: only readable scopes are returned (SHR-003). */
  visible(allowedScopeKeys: readonly string[]): SyncRecord[] {
    return this.records().filter((record) => allowedScopeKeys.includes(record.scopeKey));
  }
}

import type { ApprovalBinding, SkillStatus, SkillVersionRecord } from "./record.js";

export type ActorType = "system" | "agent" | "human" | "security" | "policy";

export interface TransitionContext {
  actor: { type: ActorType; id: string };
  reason: string;
  now?: string;
  approval?: ApprovalBinding;
  replacementId?: string;
  replacementStatus?: SkillStatus;
}

export interface SkillStore {
  get(id: string): SkillVersionRecord | undefined;
  save(record: SkillVersionRecord, expectedStatusVersion: number): boolean;
}

/** In-memory store with compare-and-swap on statusVersion. */
export class MemorySkillStore implements SkillStore {
  private readonly records = new Map<string, SkillVersionRecord>();

  get(id: string): SkillVersionRecord | undefined {
    const record = this.records.get(id);
    return record ? structuredClone(record) : undefined;
  }

  save(record: SkillVersionRecord, expectedStatusVersion: number): boolean {
    const current = this.records.get(record.id);
    const actual = current?.statusVersion ?? 0;
    if (actual !== expectedStatusVersion) return false;
    this.records.set(record.id, structuredClone(record));
    return true;
  }
}

export type TransitionResult =
  | { ok: true; record: SkillVersionRecord }
  | {
      ok: false;
      code: "stale" | "illegal" | "approval" | "separation" | "dependency";
      reason: string;
    };

const ALLOWED: Readonly<Record<SkillStatus, readonly SkillStatus[]>> = {
  captured: ["candidate", "quarantined"],
  candidate: ["validating"],
  validating: ["pending_review", "candidate", "rejected"],
  pending_review: ["pending_approval", "candidate"],
  pending_approval: ["active", "rejected"],
  active: ["quarantined", "superseded", "deprecated", "revoked"],
  quarantined: ["candidate", "active", "revoked"],
  superseded: ["archived"],
  deprecated: ["revoked", "quarantined", "archived"],
  revoked: ["archived"],
  rejected: ["archived"],
  archived: [],
};

export function isAllowedTransition(from: SkillStatus, to: SkillStatus): boolean {
  return (ALLOWED[from] ?? []).includes(to);
}

const ACTOR_RULES: Partial<Record<string, readonly ActorType[]>> = {
  "pending_review->pending_approval": ["human", "agent"],
  "pending_approval->active": ["human", "agent", "policy"],
  "active->quarantined": ["system", "security", "human"],
  "active->revoked": ["system", "security", "human"],
  "active->superseded": ["system", "human"],
  "active->deprecated": ["human"],
  "quarantined->active": ["human"],
  "quarantined->revoked": ["system", "security", "human"],
  "deprecated->revoked": ["system", "security", "human"],
};

function validateApproval(
  record: SkillVersionRecord,
  approval: ApprovalBinding | undefined,
  now: string,
): TransitionResult | undefined {
  if (!approval) {
    return { ok: false, code: "approval", reason: "approval is required" };
  }
  if (approval.manifestDigest !== record.manifestDigest) {
    return { ok: false, code: "approval", reason: "approval is bound to a different manifest" };
  }
  if (approval.approvalEpoch !== record.approvalEpoch) {
    return { ok: false, code: "approval", reason: "approval is bound to a different epoch" };
  }
  const expiresAt = Date.parse(approval.expiresAt);
  const nowMs = Date.parse(now);
  if (Number.isNaN(expiresAt) || Number.isNaN(nowMs) || expiresAt <= nowMs) {
    return { ok: false, code: "approval", reason: "approval has expired or is invalid" };
  }
  if (approval.subjectId !== record.id || approval.subjectVersion !== record.version) {
    return { ok: false, code: "approval", reason: "approval is bound to another subject" };
  }
  if (approval.contentHash !== record.contentHash || approval.risk !== record.risk) {
    return { ok: false, code: "approval", reason: "approval does not match content or risk" };
  }
  if (approval.approverPrincipalId === record.generatedByPrincipalId) {
    return { ok: false, code: "separation", reason: "generator cannot approve" };
  }
  if (record.risk === "R2") {
    if (!approval.humanProofId) {
      return { ok: false, code: "approval", reason: "R2 requires a human approval proof" };
    }
    if (!record.lastReviewerId) {
      return { ok: false, code: "separation", reason: "R2 requires a recorded reviewer" };
    }
    if (record.lastReviewerId === approval.approverPrincipalId) {
      return { ok: false, code: "separation", reason: "R2 reviewer and approver must differ" };
    }
  }
  return undefined;
}

/**
 * Applies one guarded transition. `expectedStatusVersion` implements compare-and-swap:
 * a stale writer gets `{ ok: false, code: "stale" }`.
 *
 * `approvalEpoch` only increments when approvals must be invalidated
 * (quarantine, revocation), never on a normal activation.
 */
export function transition(
  record: SkillVersionRecord,
  to: SkillStatus,
  ctx: TransitionContext,
  expectedStatusVersion: number = record.statusVersion,
): TransitionResult {
  const now = ctx.now ?? new Date().toISOString();
  if (record.statusVersion !== expectedStatusVersion) {
    return { ok: false, code: "stale", reason: "statusVersion changed" };
  }
  if (!isAllowedTransition(record.status, to)) {
    return { ok: false, code: "illegal", reason: `${record.status} -> ${to} is not allowed` };
  }
  const requiredActors = ACTOR_RULES[`${record.status}->${to}`];
  if (requiredActors && !requiredActors.includes(ctx.actor.type)) {
    return {
      ok: false,
      code: "separation",
      reason: `actor ${ctx.actor.type} may not perform ${record.status}->${to}`,
    };
  }
  if (to === "active" && ctx.approval && ctx.approval.approverPrincipalId !== ctx.actor.id) {
    return { ok: false, code: "separation", reason: "actor must be the recorded approver" };
  }
  if (to === "active" && record.risk === "R2" && ctx.actor.type !== "human") {
    return { ok: false, code: "separation", reason: "R2 activation requires a human actor" };
  }

  if (to === "active") {
    const invalid = validateApproval(record, ctx.approval, now);
    if (invalid) return invalid;
  }

  if (record.status === "pending_review" && to === "pending_approval") {
    if (ctx.actor.id === record.generatedByPrincipalId) {
      return { ok: false, code: "separation", reason: "reviewer must differ from generator" };
    }
  }

  if (record.status === "active" && to === "superseded") {
    if (!ctx.replacementId || ctx.replacementStatus !== "active") {
      return {
        ok: false,
        code: "dependency",
        reason: "replacement must be active before superseding",
      };
    }
  }

  const next: SkillVersionRecord = {
    ...record,
    ...(record.status === "pending_review" && to === "pending_approval"
      ? { lastReviewerId: ctx.actor.id }
      : {}),
    status: to,
    statusVersion: record.statusVersion + 1,
    history: [
      ...record.history,
      {
        at: now,
        from: record.status,
        to,
        version: record.version,
        contentHash: record.contentHash,
        actor: { type: ctx.actor.type, id: ctx.actor.id },
        reason: ctx.reason,
      },
    ],
  };
  if (to === "quarantined" || to === "revoked") {
    next.approvalEpoch = record.approvalEpoch + 1;
  }
  return { ok: true, record: next };
}

export interface ReplacementResult {
  previous: SkillVersionRecord;
  next: SkillVersionRecord;
}

/**
 * Atomic activation of a replacement within one lineage: the old version
 * becomes superseded and the new one active in a single logical operation.
 * The standard-name uniqueness invariant is exempted during this swap.
 */
export function replaceActive(
  previous: SkillVersionRecord,
  next: SkillVersionRecord,
  ctx: TransitionContext,
  expectedPreviousVersion: number,
  expectedNextVersion: number,
): { ok: true; result: ReplacementResult } | Extract<TransitionResult, { ok: false }> {
  if (previous.lineageId !== next.lineageId) {
    return { ok: false, code: "dependency", reason: "replacement must share the lineage" };
  }
  if (next.status !== "pending_approval") {
    return { ok: false, code: "illegal", reason: "replacement must be pending_approval" };
  }
  const activated = transition(next, "active", ctx, expectedNextVersion);
  if (!activated.ok) return activated;
  const superseded = transition(
    previous,
    "superseded",
    { ...ctx, replacementId: activated.record.id, replacementStatus: "active" },
    expectedPreviousVersion,
  );
  if (!superseded.ok) return superseded;
  return { ok: true, result: { previous: superseded.record, next: activated.record } };
}

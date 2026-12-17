import type { ApprovalBinding, SkillStatus, SkillVersionRecord } from "./record.js";

export type ActorType = "system" | "agent" | "human" | "security";

export interface TransitionContext {
  actor: { type: ActorType; id: string };
  reason: string;
  now?: string;
  approval?: ApprovalBinding;
  replacementId?: string;
  replacementStatus?: SkillStatus;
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
  quarantined: ["active", "revoked"],
  superseded: ["archived"],
  deprecated: ["revoked", "quarantined", "archived"],
  revoked: ["archived"],
  rejected: ["archived"],
  archived: [],
};

export function isAllowedTransition(from: SkillStatus, to: SkillStatus): boolean {
  return (ALLOWED[from] ?? []).includes(to);
}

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
  if (approval.expiresAt <= now) {
    return { ok: false, code: "approval", reason: "approval has expired" };
  }
  if (approval.approverPrincipalId === record.generatedByPrincipalId) {
    return { ok: false, code: "separation", reason: "generator cannot approve" };
  }
  if (record.risk === "R2") {
    if (!approval.humanProofId) {
      return { ok: false, code: "approval", reason: "R2 requires a human approval proof" };
    }
    if (record.lastReviewerId && record.lastReviewerId === approval.approverPrincipalId) {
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
  expectedPreviousVersion: number = previous.statusVersion,
): { ok: true; result: ReplacementResult } | Extract<TransitionResult, { ok: false }> {
  if (previous.lineageId !== next.lineageId) {
    return { ok: false, code: "dependency", reason: "replacement must share the lineage" };
  }
  if (next.status !== "pending_approval") {
    return { ok: false, code: "illegal", reason: "replacement must be pending_approval" };
  }
  const activated = transition(next, "active", ctx);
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

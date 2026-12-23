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

export type TransitionFailure = Extract<TransitionResult, { ok: false }>;

/** Guards a transition rule can require, executed in table order. */
export type TransitionGuardId =
  | "actorIsApprover"
  | "r2HumanActor"
  | "approval"
  | "reviewerDiffersFromGenerator"
  | "replacementActive";

/** Side effects a transition rule applies to the next record. */
export type TransitionEffectId = "recordReviewer" | "invalidateApprovals";

/**
 * One row of the transition table: from, to, who may perform it, the guards
 * that must pass and the side effects on the record. This is the single
 * source for `isAllowedTransition` and `transition`.
 */
export interface TransitionRule {
  from: SkillStatus;
  to: SkillStatus;
  /** Actor types allowed to perform it; omitted means any actor. */
  actors?: readonly ActorType[];
  guards?: readonly TransitionGuardId[];
  effects?: readonly TransitionEffectId[];
}

const ACTIVATION_GUARDS: readonly TransitionGuardId[] = Object.freeze([
  "actorIsApprover",
  "r2HumanActor",
  "approval",
]);

const RULES: TransitionRule[] = [
  { from: "captured", to: "candidate" },
  { from: "captured", to: "quarantined", effects: ["invalidateApprovals"] },
  { from: "candidate", to: "validating" },
  { from: "validating", to: "pending_review" },
  { from: "validating", to: "candidate" },
  { from: "validating", to: "rejected" },
  {
    from: "pending_review",
    to: "pending_approval",
    actors: ["human", "agent"],
    guards: ["reviewerDiffersFromGenerator"],
    effects: ["recordReviewer"],
  },
  { from: "pending_review", to: "candidate" },
  {
    from: "pending_approval",
    to: "active",
    actors: ["human", "agent", "policy"],
    guards: ACTIVATION_GUARDS,
  },
  { from: "pending_approval", to: "rejected" },
  {
    from: "active",
    to: "quarantined",
    actors: ["system", "security", "human"],
    effects: ["invalidateApprovals"],
  },
  {
    from: "active",
    to: "superseded",
    actors: ["system", "human"],
    guards: ["replacementActive"],
  },
  { from: "active", to: "deprecated", actors: ["human"] },
  {
    from: "active",
    to: "revoked",
    actors: ["system", "security", "human"],
    effects: ["invalidateApprovals"],
  },
  { from: "quarantined", to: "candidate" },
  { from: "quarantined", to: "active", actors: ["human"], guards: ACTIVATION_GUARDS },
  {
    from: "quarantined",
    to: "revoked",
    actors: ["system", "security", "human"],
    effects: ["invalidateApprovals"],
  },
  { from: "superseded", to: "archived" },
  { from: "deprecated", to: "archived" },
  { from: "deprecated", to: "quarantined", effects: ["invalidateApprovals"] },
  {
    from: "deprecated",
    to: "revoked",
    actors: ["system", "security", "human"],
    effects: ["invalidateApprovals"],
  },
  { from: "revoked", to: "archived" },
  { from: "rejected", to: "archived" },
];

/** The transition table: rows are frozen so runtime code cannot desync it from the lookup. */
export const TRANSITION_RULES: readonly TransitionRule[] = Object.freeze(
  RULES.map((rule) => Object.freeze(rule)),
);

const RULES_BY_PAIR = new Map<string, TransitionRule>();
for (const rule of TRANSITION_RULES) {
  const pair = `${rule.from}->${rule.to}`;
  if (RULES_BY_PAIR.has(pair)) throw new Error(`duplicate transition rule: ${pair}`);
  RULES_BY_PAIR.set(pair, rule);
}

export function transitionRule(from: SkillStatus, to: SkillStatus): TransitionRule | undefined {
  return RULES_BY_PAIR.get(`${from}->${to}`);
}

export function isAllowedTransition(from: SkillStatus, to: SkillStatus): boolean {
  return RULES_BY_PAIR.has(`${from}->${to}`);
}

const GUARDS: Readonly<
  Record<
    TransitionGuardId,
    (
      record: SkillVersionRecord,
      ctx: TransitionContext,
      now: string,
    ) => TransitionFailure | undefined
  >
> = {
  actorIsApprover: (_record, ctx) => {
    if (!ctx.approval) {
      return { ok: false, code: "approval", reason: "approval is required" };
    }
    return ctx.approval.approverPrincipalId !== ctx.actor.id
      ? { ok: false, code: "separation", reason: "actor must be the recorded approver" }
      : undefined;
  },
  r2HumanActor: (record, ctx) =>
    record.risk === "R2" && ctx.actor.type !== "human"
      ? { ok: false, code: "separation", reason: "R2 activation requires a human actor" }
      : undefined,
  approval: (record, ctx, now) => validateApproval(record, ctx.approval, now),
  reviewerDiffersFromGenerator: (record, ctx) =>
    ctx.actor.id === record.generatedByPrincipalId
      ? { ok: false, code: "separation", reason: "reviewer must differ from generator" }
      : undefined,
  replacementActive: (_record, ctx) =>
    !ctx.replacementId || ctx.replacementStatus !== "active"
      ? { ok: false, code: "dependency", reason: "replacement must be active before superseding" }
      : undefined,
};

const EFFECTS: Readonly<
  Record<
    TransitionEffectId,
    (next: SkillVersionRecord, previous: SkillVersionRecord, ctx: TransitionContext) => void
  >
> = {
  recordReviewer: (next, _previous, ctx) => {
    next.lastReviewerId = ctx.actor.id;
  },
  invalidateApprovals: (next, previous) => {
    next.approvalEpoch = previous.approvalEpoch + 1;
  },
};

function validateApproval(
  record: SkillVersionRecord,
  approval: ApprovalBinding | undefined,
  now: string,
): TransitionFailure | undefined {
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
  const rule = transitionRule(record.status, to);
  if (!rule) {
    return { ok: false, code: "illegal", reason: `${record.status} -> ${to} is not allowed` };
  }
  if (rule.actors && !rule.actors.includes(ctx.actor.type)) {
    return {
      ok: false,
      code: "separation",
      reason: `actor ${ctx.actor.type} may not perform ${record.status}->${to}`,
    };
  }
  for (const guard of rule.guards ?? []) {
    const invalid = GUARDS[guard](record, ctx, now);
    if (invalid) return invalid;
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
  for (const effect of rule.effects ?? []) EFFECTS[effect](next, record, ctx);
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

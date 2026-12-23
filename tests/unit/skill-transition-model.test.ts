import { describe, expect, it } from "vitest";
import {
  type ActorType,
  TRANSITION_RULES,
  type TransitionContext,
  type TransitionRule,
  transition,
  transitionRule,
} from "../../src/skill/lifecycle.js";
import type { ApprovalBinding, SkillStatus, SkillVersionRecord } from "../../src/skill/record.js";

const NOW = "2026-12-23T00:00:00.000Z";

/** Exhaustive by construction: a new status fails the typecheck here. */
const STATUSES: Record<SkillStatus, true> = {
  captured: true,
  candidate: true,
  validating: true,
  pending_review: true,
  pending_approval: true,
  active: true,
  quarantined: true,
  superseded: true,
  deprecated: true,
  revoked: true,
  rejected: true,
  archived: true,
};
const ALL_STATUSES = Object.keys(STATUSES) as SkillStatus[];
/** Exhaustive by construction: a new actor type fails the typecheck here. */
const ACTORS: Record<ActorType, true> = {
  system: true,
  agent: true,
  human: true,
  security: true,
  policy: true,
};
const ACTOR_TYPES = Object.keys(ACTORS) as ActorType[];

function record(overrides: Partial<SkillVersionRecord> = {}): SkillVersionRecord {
  return {
    id: "sk_a",
    lineageId: "lin_a",
    name: "pdf",
    version: 3,
    status: "captured",
    statusVersion: 1,
    approvalEpoch: 2,
    contentHash: "a".repeat(64),
    manifestDigest: "b".repeat(64),
    classification: "D1",
    risk: "R1",
    capabilities: [],
    scopeKey: "org-a__repo-a",
    appliesWhen: [],
    notAppliesWhen: [],
    requires: [],
    conflictsWith: [],
    generatedByPrincipalId: "agent-1",
    lastReviewerId: "human-2",
    history: [],
    ...overrides,
  };
}

function approvalFor(skill: SkillVersionRecord): ApprovalBinding {
  return {
    approvalId: "ap_1",
    subjectId: skill.id,
    subjectVersion: skill.version,
    contentHash: skill.contentHash,
    manifestDigest: skill.manifestDigest,
    approvalEpoch: skill.approvalEpoch,
    risk: skill.risk,
    expiresAt: "2027-01-01T00:00:00.000Z",
    approverPrincipalId: "human-1",
    approverRole: "maintainer",
  };
}

/** A context that satisfies every guard the rule declares. */
function contextFor(rule: TransitionRule, skill: SkillVersionRecord): TransitionContext {
  const approval = rule.guards?.includes("approval") ? approvalFor(skill) : undefined;
  const actorType = rule.actors?.[0] ?? "human";
  const actorId =
    rule.guards?.includes("actorIsApprover") && approval ? approval.approverPrincipalId : "human-1";
  return {
    actor: { type: actorType, id: actorId },
    reason: "model test",
    now: NOW,
    ...(approval ? { approval } : {}),
    ...(rule.guards?.includes("replacementActive")
      ? { replacementId: "sk_replacement", replacementStatus: "active" as const }
      : {}),
  };
}

/**
 * Effects the specification implies for a pair, written independently of the
 * table: approvals are invalidated when a skill enters quarantine or revocation,
 * and the reviewer is recorded on the review hand-off.
 */
function expectedEffects(
  from: SkillStatus,
  to: SkillStatus,
): { invalidateApprovals: boolean; recordReviewer: boolean } {
  return {
    invalidateApprovals: to === "quarantined" || to === "revoked",
    recordReviewer: from === "pending_review" && to === "pending_approval",
  };
}

/** The reference model: the next record derived from the specification. */
function modelNext(
  skill: SkillVersionRecord,
  rule: TransitionRule,
  ctx: TransitionContext,
): SkillVersionRecord {
  const effects = expectedEffects(rule.from, rule.to);
  const next: SkillVersionRecord = {
    ...skill,
    status: rule.to,
    statusVersion: skill.statusVersion + 1,
    history: [
      ...skill.history,
      {
        at: NOW,
        from: skill.status,
        to: rule.to,
        version: skill.version,
        contentHash: skill.contentHash,
        actor: { type: ctx.actor.type, id: ctx.actor.id },
        reason: ctx.reason,
      },
    ],
  };
  if (effects.recordReviewer) next.lastReviewerId = ctx.actor.id;
  if (effects.invalidateApprovals) next.approvalEpoch = skill.approvalEpoch + 1;
  return next;
}

const pair = (rule: TransitionRule): string => `${rule.from}->${rule.to}`;

describe("transition table model", () => {
  it("allows exactly the pairs in the table and rejects every other pair", () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        const rule = transitionRule(from, to);
        const skill = record({ status: from });
        // Illegal pairs must lose even against a fully valid approval.
        const context = rule
          ? contextFor(rule, skill)
          : {
              actor: { type: "human" as const, id: "human-1" },
              reason: "model test",
              now: NOW,
              approval: approvalFor(skill),
            };
        const result = transition(skill, to, context);
        if (rule) {
          expect(result.ok, `${from}->${to} should be allowed`).toBe(true);
        } else {
          expect(result, `${from}->${to} should be illegal`).toEqual(
            expect.objectContaining({ ok: false, code: "illegal" }),
          );
        }
      }
    }
  });

  it("produces exactly the model record for every allowed pair", () => {
    for (const rule of TRANSITION_RULES) {
      const skill = record({ status: rule.from });
      const context = contextFor(rule, skill);
      const result = transition(skill, rule.to, context);
      if (!result.ok) throw new Error(`${pair(rule)} failed: ${result.reason}`);
      expect(result.record, pair(rule)).toEqual(modelNext(skill, rule, context));
      expect(result.record.version).toBe(skill.version);
    }
  });

  it("rejects every allowed pair with a stale statusVersion (CAS race)", () => {
    for (const rule of TRANSITION_RULES) {
      const skill = record({ status: rule.from, statusVersion: 2 });
      const result = transition(skill, rule.to, contextFor(rule, skill), 1);
      expect(result, pair(rule)).toEqual(expect.objectContaining({ ok: false, code: "stale" }));
    }
  });

  it("binds activation approvals to every governance field", () => {
    const activations = TRANSITION_RULES.filter((rule) => rule.to === "active");
    expect(activations.length).toBeGreaterThan(0);
    for (const rule of activations) {
      const skill = record({ status: rule.from });
      const valid = contextFor(rule, skill);
      const approval = valid.approval as ApprovalBinding;
      const mutations: [string, Partial<ApprovalBinding>][] = [
        ["subject", { subjectId: "sk_other" }],
        ["version", { subjectVersion: 2 }],
        ["content", { contentHash: "c".repeat(64) }],
        ["manifest", { manifestDigest: "d".repeat(64) }],
        ["epoch", { approvalEpoch: 1 }],
        ["risk", { risk: "R2" }],
        ["expiry", { expiresAt: "2026-01-01T00:00:00.000Z" }],
      ];
      for (const [label, mutation] of mutations) {
        const result = transition(skill, rule.to, {
          ...valid,
          approval: { ...approval, ...mutation },
        });
        expect(result, `${pair(rule)} ${label}`).toEqual(
          expect.objectContaining({ ok: false, code: "approval" }),
        );
      }
      // The recorded approver must be the actor.
      expect(
        transition(skill, rule.to, {
          ...valid,
          actor: { type: valid.actor.type, id: "human-9" },
        }),
        pair(rule),
      ).toEqual(expect.objectContaining({ ok: false, code: "separation" }));
      // Generator and approver must differ.
      expect(
        transition(skill, rule.to, {
          ...valid,
          actor: { type: valid.actor.type, id: "agent-1" },
          approval: { ...approval, approverPrincipalId: "agent-1" },
        }),
        pair(rule),
      ).toEqual(expect.objectContaining({ ok: false, code: "separation" }));
    }
  });

  it("requires the reviewer to differ from the generator", () => {
    const rule = transitionRule("pending_review", "pending_approval");
    if (!rule) throw new Error("missing rule");
    const skill = record({ status: "pending_review" });
    expect(
      transition(skill, rule.to, {
        ...contextFor(rule, skill),
        actor: { type: "human", id: skill.generatedByPrincipalId },
      }),
    ).toEqual(
      expect.objectContaining({
        ok: false,
        code: "separation",
        reason: "reviewer must differ from generator",
      }),
    );
  });

  it("requires an active replacement before superseding", () => {
    const rule = transitionRule("active", "superseded");
    if (!rule) throw new Error("missing rule");
    const skill = record({ status: "active" });
    const base = { actor: { type: "human" as const, id: "human-1" }, reason: "x", now: NOW };
    expect(transition(skill, rule.to, base)).toEqual(
      expect.objectContaining({ ok: false, code: "dependency" }),
    );
    expect(
      transition(skill, rule.to, {
        ...base,
        replacementId: "sk_next",
        replacementStatus: "pending_approval",
      }),
    ).toEqual(expect.objectContaining({ ok: false, code: "dependency" }));
  });

  it("requires a human actor for R2 activation", () => {
    const rule = transitionRule("pending_approval", "active");
    if (!rule) throw new Error("missing rule");
    const skill = record({ status: "pending_approval", risk: "R2" });
    const context = contextFor(rule, skill);
    const approval = { ...(context.approval as ApprovalBinding), risk: "R2" as const };
    for (const actorType of (rule.actors ?? []).filter((type) => type !== "human")) {
      expect(
        transition(skill, rule.to, {
          ...context,
          actor: { type: actorType, id: approval.approverPrincipalId },
          approval,
        }),
        actorType,
      ).toEqual(
        expect.objectContaining({
          ok: false,
          code: "separation",
          reason: expect.stringMatching(/R2/),
        }),
      );
    }
    expect(
      transition(skill, rule.to, {
        ...context,
        actor: { type: "human", id: approval.approverPrincipalId },
        approval: { ...approval, humanProofId: "proof-1" },
      }),
    ).toEqual(expect.objectContaining({ ok: true }));
  });

  it("never revives a revoked skill (revocation precedence)", () => {
    const revoked = record({ status: "revoked" });
    expect(
      transition(revoked, "archived", {
        actor: { type: "human", id: "h" },
        reason: "archive",
        now: NOW,
      }),
    ).toEqual(expect.objectContaining({ ok: true }));
    for (const to of ALL_STATUSES.filter((status) => status !== "archived")) {
      const result = transition(revoked, to, {
        actor: { type: "human", id: "human-1" },
        reason: "revive",
        now: NOW,
        approval: approvalFor(revoked),
      });
      expect(result, `revoked->${to}`).toEqual(
        expect.objectContaining({ ok: false, code: "illegal" }),
      );
    }
  });

  it("keeps actor restrictions from the table", () => {
    for (const rule of TRANSITION_RULES) {
      if (!rule.actors) continue;
      for (const actorType of ACTOR_TYPES) {
        const skill = record({ status: rule.from });
        const context = { ...contextFor(rule, skill), actor: { type: actorType, id: "human-1" } };
        const result = transition(skill, rule.to, context);
        if (rule.actors.includes(actorType)) {
          expect(result.ok, `${pair(rule)} ${actorType}`).toBe(true);
        } else {
          expect(result, `${pair(rule)} ${actorType}`).toEqual(
            expect.objectContaining({ ok: false, code: "separation" }),
          );
        }
      }
    }
  });
});

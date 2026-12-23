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
const ALL_STATUSES: SkillStatus[] = [
  "captured",
  "candidate",
  "validating",
  "pending_review",
  "pending_approval",
  "active",
  "quarantined",
  "superseded",
  "deprecated",
  "revoked",
  "rejected",
  "archived",
];
const ACTOR_TYPES: ActorType[] = ["system", "agent", "human", "security", "policy"];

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
  const actorType = (rule.actors?.[0] ?? "human") as ActorType;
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

/** The reference model: the next record derived from the table row alone. */
function modelNext(skill: SkillVersionRecord, rule: TransitionRule): SkillVersionRecord {
  const next: SkillVersionRecord = {
    ...skill,
    status: rule.to,
    statusVersion: skill.statusVersion + 1,
    history: [
      ...skill.history,
      expect.objectContaining({ from: skill.status, to: rule.to, reason: "model test" }),
    ],
  };
  if (rule.effects?.includes("recordReviewer")) next.lastReviewerId = "human-1";
  if (rule.effects?.includes("invalidateApprovals")) next.approvalEpoch = skill.approvalEpoch + 1;
  return next;
}

const pair = (rule: TransitionRule): string => `${rule.from}->${rule.to}`;

describe("transition table model", () => {
  it("allows exactly the pairs in the table and rejects every other pair", () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        const rule = transitionRule(from, to);
        const skill = record({ status: from });
        const result = transition(skill, to, contextFor(rule ?? { from, to }, skill));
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
      const result = transition(skill, rule.to, contextFor(rule, skill));
      if (!result.ok) throw new Error(`${pair(rule)} failed: ${result.reason}`);
      expect(result.record, pair(rule)).toEqual(modelNext(skill, rule));
      // History grows by exactly one entry and the version is untouched.
      expect(result.record.history).toHaveLength(skill.history.length + 1);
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
      // Generator and approver must differ.
      expect(
        transition(skill, rule.to, {
          ...valid,
          actor: { type: valid.actor.type, id: "agent-1" },
          approval: { ...approval, approverPrincipalId: "agent-1" },
        }),
      ).toEqual(expect.objectContaining({ ok: false, code: "separation" }));
    }
  });

  it("requires a human actor for R2 activation", () => {
    for (const rule of TRANSITION_RULES.filter((entry) => entry.to === "active")) {
      const skill = record({ status: rule.from, risk: "R2" });
      const context = contextFor(rule, skill);
      const result = transition(skill, rule.to, {
        ...context,
        actor: { type: "agent", id: (context.approval as ApprovalBinding).approverPrincipalId },
        approval: { ...(context.approval as ApprovalBinding), risk: "R2" },
      });
      expect(result.ok, pair(rule)).toBe(false);
      if (!result.ok) {
        expect(result.code, pair(rule)).toBe("separation");
        // When the table lets an agent perform the pair, the R2 guard is what rejects it.
        if (rule.actors?.includes("agent")) expect(result.reason, pair(rule)).toMatch(/R2/);
      }
    }
  });

  it("never revives a revoked skill (revocation precedence)", () => {
    for (const to of ALL_STATUSES) {
      if (to === "archived") continue;
      const result = transition(record({ status: "revoked" }), to, {
        actor: { type: "human", id: "human-1" },
        reason: "revive",
        now: NOW,
        approval: approvalFor(record({ status: "revoked" })),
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

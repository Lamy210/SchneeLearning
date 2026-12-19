import { describe, expect, it } from "vitest";
import type { DiagnosticEnvelope } from "../../src/quality/diagnostic.js";
import {
  attachEvaluation,
  deriveRuleCandidates,
  evaluateRuleCandidate,
  gateWeakeningReason,
  promoteToError,
  rollbackPlan,
} from "../../src/quality/learned-rules.js";
import type { QualityRule } from "../../src/quality/rules.js";

const AT = "2026-12-19T00:00:00.000Z";

function envelope(overrides: Partial<DiagnosticEnvelope> = {}): DiagnosticEnvelope {
  return {
    schemaVersion: 1,
    id: "dg_1",
    source: "biome",
    ruleId: "noExplicitAny",
    severity: "warning",
    message: "Unexpected any",
    fingerprint: "f".repeat(64),
    occurrence: { count: 1, firstSeenAt: AT, lastSeenAt: AT, sessions: ["s1"] },
    recurrence: "recurring",
    classification: "semantic-lint",
    ...overrides,
  };
}

describe("rule candidate derivation", () => {
  it("creates a candidate with evidence once the threshold is reached", () => {
    const candidates = deriveRuleCandidates([
      envelope({
        occurrence: { count: 3, firstSeenAt: "t1", lastSeenAt: "t2", sessions: [] },
        file: "a.ts",
      }),
      envelope({
        fingerprint: "f".repeat(64),
        occurrence: { count: 2, firstSeenAt: "t1", lastSeenAt: "t3", sessions: [] },
        file: "b.ts",
      }),
    ]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.ruleId).toBe("noExplicitAny");
    expect(candidates[0]?.evidence).toEqual({
      count: 5,
      files: ["a.ts", "b.ts"],
      firstSeenAt: "t1",
      lastSeenAt: "t3",
    });
  });

  it("does not duplicate an existing rule", () => {
    expect(
      deriveRuleCandidates(
        [envelope({ occurrence: { count: 9, firstSeenAt: AT, lastSeenAt: AT, sessions: [] } })],
        {
          existingRules: ["noExplicitAny"],
        },
      ),
    ).toEqual([]);
  });

  it("ignores format-only diagnostics", () => {
    expect(
      deriveRuleCandidates([
        envelope({
          classification: "format-only",
          ruleId: "format",
          occurrence: { count: 9, firstSeenAt: AT, lastSeenAt: AT, sessions: [] },
        }),
      ]),
    ).toEqual([]);
  });

  it("is deterministic and respects a custom threshold", () => {
    const input = [
      envelope({ occurrence: { count: 2, firstSeenAt: AT, lastSeenAt: AT, sessions: [] } }),
    ];
    expect(deriveRuleCandidates(input, { threshold: 2 })).toEqual(
      deriveRuleCandidates(input, { threshold: 2 }),
    );
    expect(deriveRuleCandidates(input, { threshold: 3 })).toEqual([]);
  });
});

describe("rule candidate evaluation", () => {
  const candidate = deriveRuleCandidates([
    envelope({ occurrence: { count: 5, firstSeenAt: AT, lastSeenAt: AT, sessions: [] } }),
  ])[0];
  if (!candidate) throw new Error("expected a candidate");

  it("rejects candidates with too many false positives", () => {
    const evaluation = evaluateRuleCandidate(candidate, {
      samples: 10,
      falsePositives: 4,
      runtimeImpactMs: 5,
    });
    expect(evaluation.acceptable).toBe(false);
    expect(evaluation.reasons.join()).toContain("false positive rate");
  });

  it("rejects a rule that already exists", () => {
    const evaluation = evaluateRuleCandidate(candidate, {
      samples: 10,
      falsePositives: 0,
      runtimeImpactMs: 5,
      existingRules: [candidate.ruleId],
    });
    expect(evaluation.matchesExistingRule).toBe(true);
    expect(evaluation.acceptable).toBe(false);
  });

  it("records runtime impact for the approval decision without auto-rejecting", () => {
    const evaluation = evaluateRuleCandidate(candidate, {
      samples: 10,
      falsePositives: 0,
      runtimeImpactMs: 500,
    });
    expect(evaluation.acceptable).toBe(true);
    expect(evaluation.reasons.join()).toContain("runtime impact");
  });
});

describe("staged rollout", () => {
  const candidate = deriveRuleCandidates([
    envelope({ occurrence: { count: 5, firstSeenAt: AT, lastSeenAt: AT, sessions: [] } }),
  ])[0];
  if (!candidate) throw new Error("expected a candidate");
  const evaluation = evaluateRuleCandidate(candidate, {
    samples: 10,
    falsePositives: 0,
    runtimeImpactMs: 5,
  });

  it("requires an evaluation, human review and acceptable impact before error", () => {
    expect(
      promoteToError({ evaluation: undefined, humanApproved: true, impactAcceptable: true }),
    ).toEqual(expect.objectContaining({ ok: false, code: "not-evaluated" }));
    expect(promoteToError({ evaluation, humanApproved: false, impactAcceptable: true })).toEqual(
      expect.objectContaining({ ok: false, code: "no-human-approval" }),
    );
    expect(promoteToError({ evaluation, humanApproved: true, impactAcceptable: false })).toEqual(
      expect.objectContaining({ ok: false, code: "impact-not-acceptable" }),
    );
    expect(promoteToError({ evaluation, humanApproved: true, impactAcceptable: true })).toEqual(
      expect.objectContaining({ ok: true, stage: "error" }),
    );
  });

  it("provides a rollback procedure", () => {
    const plan = rollbackPlan({
      ruleId: "noExplicitAny",
      currentPolicyVersion: 5,
      restorePolicyVersion: 4,
    });
    expect(plan.restoresPolicyVersion).toBe(4);
    expect(plan.steps[0]).toContain("v4");
    expect(plan.steps.join()).toContain("noExplicitAny");
  });

  it("keeps the evaluation attached to the candidate", () => {
    expect(attachEvaluation(candidate, evaluation).evaluation).toEqual(evaluation);
  });
});

describe("gate weakening", () => {
  const rule: QualityRule = {
    id: "noExplicitAny",
    enabled: true,
    severity: "error",
    threshold: 10,
  };

  it("refuses disabling, lowering severity and raising thresholds", () => {
    expect(
      gateWeakeningReason(rule, { ruleId: rule.id, enabled: false, reason: "noise" }),
    ).toContain("disabling");
    expect(
      gateWeakeningReason(rule, { ruleId: rule.id, severity: "warning", reason: "noise" }),
    ).toContain("severity");
    expect(
      gateWeakeningReason(rule, { ruleId: rule.id, threshold: 20, reason: "noise" }),
    ).toContain("threshold");
  });

  it("allows strengthening changes", () => {
    expect(
      gateWeakeningReason(rule, { ruleId: rule.id, severity: "error", reason: "same" }),
    ).toBeUndefined();
    expect(
      gateWeakeningReason(rule, { ruleId: rule.id, threshold: 5, reason: "tighter" }),
    ).toBeUndefined();
    expect(
      gateWeakeningReason(rule, { ruleId: rule.id, enabled: true, reason: "noop" }),
    ).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import {
  applyQualityRuleChange,
  type HumanApproval,
  proposeQualityRuleChange,
  type QualityPolicy,
} from "../../src/quality/rules.js";

const NOW = "2026-12-19T00:00:00.000Z";

function policy(): QualityPolicy {
  return {
    schemaVersion: 1,
    policyVersion: 3,
    rules: [
      { id: "noExplicitAny", enabled: true, severity: "error" },
      { id: "maxFunctionLength", enabled: true, severity: "warning", threshold: 80 },
    ],
    updatedAt: NOW,
  };
}

function approval(overrides: Partial<HumanApproval> = {}): HumanApproval {
  return {
    approvalId: "ap_1",
    proposalDigest: "d".repeat(64),
    risk: "R2",
    approvedBy: { type: "human", id: "user-a" },
    approvedAt: NOW,
    ...overrides,
  };
}

describe("quality rule proposals", () => {
  it("is deterministic and never changes the policy by itself", () => {
    const before = policy();
    const change = { ruleId: "maxFunctionLength", threshold: 120, reason: "too noisy" };
    const one = proposeQualityRuleChange({
      policy: before,
      change,
      createdBy: "agent-1",
      now: NOW,
    });
    const two = proposeQualityRuleChange({
      policy: before,
      change,
      createdBy: "agent-1",
      now: NOW,
    });
    expect(one).toEqual(two);
    expect(one.requiresApproval).toBe("R2");
    expect(before.rules[1]?.threshold).toBe(80);
  });
});

describe("quality rule approval boundary", () => {
  function proposal() {
    return proposeQualityRuleChange({
      policy: policy(),
      change: { ruleId: "maxFunctionLength", severity: "error", reason: "tighten" },
      createdBy: "agent-1",
      now: NOW,
    });
  }

  it("rejects without approval", () => {
    expect(applyQualityRuleChange(policy(), proposal(), undefined)).toEqual(
      expect.objectContaining({ ok: false, code: "no-approval" }),
    );
  });

  it("rejects agent approval", () => {
    const withAgent = approval({
      proposalDigest: proposal().digest,
      approvedBy: { type: "agent", id: "agent-1" },
    });
    expect(applyQualityRuleChange(policy(), proposal(), withAgent)).toEqual(
      expect.objectContaining({ ok: false, code: "not-human" }),
    );
  });

  it("rejects non-R2 approval", () => {
    const withR1 = approval({ proposalDigest: proposal().digest, risk: "R1" });
    expect(applyQualityRuleChange(policy(), proposal(), withR1)).toEqual(
      expect.objectContaining({ ok: false, code: "not-r2" }),
    );
  });

  it("rejects an approval for another proposal", () => {
    expect(applyQualityRuleChange(policy(), proposal(), approval())).toEqual(
      expect.objectContaining({ ok: false, code: "digest-mismatch" }),
    );
  });

  it("rejects a stale base policy", () => {
    const stale = { ...policy(), policyVersion: 4 };
    const valid = approval({ proposalDigest: proposal().digest });
    expect(applyQualityRuleChange(stale, proposal(), valid)).toEqual(
      expect.objectContaining({ ok: false, code: "stale-base" }),
    );
  });

  it("rejects unknown rules", () => {
    const unknown = proposeQualityRuleChange({
      policy: policy(),
      change: { ruleId: "missing", enabled: false, reason: "x" },
      createdBy: "agent-1",
      now: NOW,
    });
    const valid = approval({ proposalDigest: unknown.digest });
    expect(applyQualityRuleChange(policy(), unknown, valid)).toEqual(
      expect.objectContaining({ ok: false, code: "unknown-rule" }),
    );
  });

  it("applies with a matching human R2 approval and keeps history", () => {
    const proposal = proposeQualityRuleChange({
      policy: policy(),
      change: { ruleId: "maxFunctionLength", severity: "error", reason: "tighten" },
      createdBy: "agent-1",
      now: NOW,
    });
    const result = applyQualityRuleChange(
      policy(),
      proposal,
      approval({ proposalDigest: proposal.digest }),
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.policy.policyVersion).toBe(4);
    expect(result.policy.rules[1]?.severity).toBe("error");
    expect(result.policy.rules[1]?.threshold).toBe(80);
    expect(result.history).toEqual(
      expect.objectContaining({ fromVersion: 3, toVersion: 4, approvedBy: "user-a" }),
    );
  });

  it("removes a threshold when the change sets null", () => {
    const proposal = proposeQualityRuleChange({
      policy: policy(),
      change: { ruleId: "maxFunctionLength", threshold: null, reason: "drop threshold" },
      createdBy: "agent-1",
      now: NOW,
    });
    const result = applyQualityRuleChange(
      policy(),
      proposal,
      approval({ proposalDigest: proposal.digest }),
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.policy.rules[1]?.threshold).toBeUndefined();
  });
});

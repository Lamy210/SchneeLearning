import { describe, expect, it } from "vitest";
import {
  type ApprovalDecision,
  ApprovalRegistry,
  type ApprovalTarget,
  approvalKey,
  toApprovalBinding,
} from "../../src/skill/approval.js";

const NOW = new Date("2026-12-23T00:00:00.000Z");

function target(overrides: Partial<ApprovalTarget> = {}): ApprovalTarget {
  return {
    subjectId: "sk_a",
    subjectVersion: 3,
    contentHash: "a".repeat(64),
    manifestDigest: "b".repeat(64),
    approvalEpoch: 2,
    risk: "R1",
    ...overrides,
  };
}

function decision(overrides: Partial<ApprovalDecision> = {}): ApprovalDecision {
  return {
    approvalId: "ap_1",
    target: target(),
    requiredApproverRole: "maintainer",
    approverPrincipalId: "human-1",
    decision: "approved",
    decidedAt: "2026-12-20T00:00:00.000Z",
    expiresAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const keyOf = (entry: ApprovalDecision): string => new ApprovalRegistry().keyOf(entry);

describe("approval ledger (SKILL-050..053)", () => {
  it("keys approvals by manifest, epoch, risk and role only", () => {
    const base = decision();
    const key = keyOf(base);
    expect(keyOf(decision({ target: target({ subjectId: "sk_other", subjectVersion: 9 }) }))).toBe(
      key,
    );
    for (const changed of [
      decision({ target: target({ manifestDigest: "c".repeat(64) }) }),
      decision({ target: target({ approvalEpoch: 3 }) }),
      decision({ target: target({ risk: "R2" }) }),
      decision({ requiredApproverRole: "admin" }),
    ]) {
      expect(keyOf(changed), JSON.stringify(changed.target)).not.toBe(key);
    }
  });

  it("records a decision once and refuses an approval id reused with other content", () => {
    const registry = new ApprovalRegistry();
    const first = registry.record(decision());
    expect(first.created).toBe(true);
    expect(first.resolution.state).toBe("approved");
    expect(registry.record(decision()).created).toBe(false);
    expect(registry.resolve(keyOf(decision())).decisions).toHaveLength(1);
    expect(() => registry.record(decision({ decision: "rejected" }))).toThrow(
      /already recorded with different content/,
    );
  });

  it("reuses an unexpired approval but not an expired one", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision());
    const key = keyOf(decision());
    expect(registry.reusable(key, NOW)?.approvalId).toBe("ap_1");
    expect(registry.reusable(key, new Date("2027-02-01T00:00:00.000Z"))).toBeUndefined();
    expect(registry.resolve(key, new Date("2027-02-01T00:00:00.000Z")).state).toBe("expired");
  });

  it("reports a conflict when approvals and rejections are both live", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision());
    registry.record(decision({ approvalId: "ap_2", decision: "rejected" }));
    const resolution = registry.resolve(keyOf(decision()), NOW);
    expect(resolution.state).toBe("conflict");
    expect(resolution.record).toBeUndefined();
    expect(resolution.requiresHumanReview).toBe(true);
    expect(registry.reusable(keyOf(decision()), NOW)).toBeUndefined();
  });

  it("keeps a rejection explicit and never reuses it", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision({ decision: "rejected" }));
    expect(registry.resolve(keyOf(decision()), NOW)).toEqual(
      expect.objectContaining({ state: "rejected", requiresHumanReview: false }),
    );
    expect(registry.reusable(keyOf(decision()), NOW)).toBeUndefined();
  });

  it("lets revocation outrank any recorded approval", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision());
    const key = keyOf(decision());
    registry.revoke(key);
    expect(registry.resolve(key, NOW)).toEqual(
      expect.objectContaining({ state: "revoked", requiresHumanReview: true }),
    );
    expect(registry.reusable(key, NOW)).toBeUndefined();
  });

  it("converts a decision into a lifecycle approval binding", () => {
    const binding = toApprovalBinding(decision());
    expect(binding).toEqual({
      approvalId: "ap_1",
      subjectId: "sk_a",
      subjectVersion: 3,
      contentHash: "a".repeat(64),
      manifestDigest: "b".repeat(64),
      approvalEpoch: 2,
      risk: "R1",
      expiresAt: "2027-01-01T00:00:00.000Z",
      approverPrincipalId: "human-1",
      approverRole: "maintainer",
    });
    expect(
      approvalKey({
        manifestDigest: binding.manifestDigest,
        approvalEpoch: binding.approvalEpoch,
        risk: binding.risk,
        requiredApproverRole: binding.approverRole,
      }),
    ).toBe(keyOf(decision()));
  });
});

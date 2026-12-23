import { describe, expect, it } from "vitest";
import {
  type ApprovalDecision,
  ApprovalRegistry,
  type ApprovalTarget,
  toApprovalBinding,
} from "../../src/skill/approval.js";
import { transition } from "../../src/skill/lifecycle.js";
import type { SkillVersionRecord } from "../../src/skill/record.js";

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

function keyOf(entry: ApprovalDecision): string {
  return new ApprovalRegistry().keyOf(entry);
}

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

  it("records a decision once and keeps approval ids unique across keys", () => {
    const registry = new ApprovalRegistry();
    expect(registry.record(decision(), { now: NOW }).created).toBe(true);
    expect(registry.record(decision(), { now: NOW }).created).toBe(false);
    expect(registry.resolve(keyOf(decision()), NOW).decisions).toHaveLength(1);
    expect(() => registry.record(decision({ decision: "rejected" }), { now: NOW })).toThrow(
      /already recorded with different content/,
    );
    // The same approval id cannot identify a second approval under another key.
    expect(() =>
      registry.record(decision({ target: target({ manifestDigest: "d".repeat(64) }) }), {
        now: NOW,
      }),
    ).toThrow(/already recorded with different content/);
  });

  it("rejects malformed decision intervals", () => {
    const registry = new ApprovalRegistry();
    expect(() => registry.record(decision({ decidedAt: "soon" }), { now: NOW })).toThrow(
      /invalid decidedAt or expiresAt/,
    );
    expect(() =>
      registry.record(decision({ expiresAt: "2026-12-19T00:00:00.000Z" }), { now: NOW }),
    ).toThrow(/expires before it was decided/);
    expect(() =>
      registry.record(decision({ decidedAt: "2026-12-30T00:00:00.000Z" }), { now: NOW }),
    ).toThrow(/decided in the future/);
  });

  it("reuses an unexpired approval but not an expired one", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision(), { now: NOW });
    const key = keyOf(decision());
    expect(registry.reusable(key, NOW)?.approvalId).toBe("ap_1");
    // Exactly at expiry it is no longer usable.
    expect(registry.reusable(key, new Date("2027-01-01T00:00:00.000Z"))).toBeUndefined();
    expect(registry.resolve(key, new Date("2027-02-01T00:00:00.000Z")).state).toBe("expired");
    // An unparsable expiry fails closed.
    expect(registry.resolve(key, new Date("invalid")).state).toBe("expired");
  });

  it("fails closed on an unparsable clock", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision(), { now: NOW });
    const key = keyOf(decision());
    expect(registry.resolve(key, new Date("invalid"))).toEqual(
      expect.objectContaining({ state: "expired" }),
    );
    expect(registry.reusable(key, new Date("invalid"))).toBeUndefined();
  });

  it("reports a conflict when approvals and rejections are both live", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision(), { now: NOW });
    registry.record(decision({ approvalId: "ap_2", decision: "rejected" }), { now: NOW });
    const resolution = registry.resolve(keyOf(decision()), NOW);
    expect(resolution.state).toBe("conflict");
    expect(resolution.record).toBeUndefined();
    expect(resolution.requiresHumanReview).toBe(true);
    expect(registry.reusable(keyOf(decision()), NOW)).toBeUndefined();
  });

  it("keeps a rejection explicit and never reuses it", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision({ decision: "rejected" }), { now: NOW });
    expect(registry.resolve(keyOf(decision()), NOW)).toEqual(
      expect.objectContaining({ state: "rejected", requiresHumanReview: false }),
    );
    expect(registry.reusable(keyOf(decision()), NOW)).toBeUndefined();
  });

  it("prefers the approval with the latest expiry", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision(), { now: NOW });
    registry.record(decision({ approvalId: "ap_2", expiresAt: "2027-06-01T00:00:00.000Z" }), {
      now: NOW,
    });
    expect(registry.reusable(keyOf(decision()), NOW)?.approvalId).toBe("ap_2");
  });

  it("lets revocation outrank any recorded approval", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision(), { now: NOW });
    const key = keyOf(decision());
    registry.revoke(key);
    expect(registry.resolve(key, NOW)).toEqual(
      expect.objectContaining({ state: "revoked", requiresHumanReview: true }),
    );
    expect(registry.reusable(key, NOW)).toBeUndefined();
    // Revocation survives later recordings.
    registry.record(decision({ approvalId: "ap_2" }), { now: NOW });
    expect(registry.resolve(key, NOW).state).toBe("revoked");
    // An unknown key can be revoked too.
    registry.revoke("unknown");
    expect(registry.resolve("unknown", NOW).state).toBe("revoked");
  });

  it("reports expired for a key that was never recorded", () => {
    expect(new ApprovalRegistry().resolve("unknown", NOW)).toEqual(
      expect.objectContaining({ state: "expired", decisions: [] }),
    );
  });

  it("isolates the ledger from callers mutating returned decisions", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision(), { now: NOW });
    const key = keyOf(decision());
    const [returned] = registry.resolve(key, NOW).decisions;
    if (!returned) throw new Error("expected a decision");
    returned.decision = "rejected";
    expect(registry.resolve(key, NOW).state).toBe("approved");
    // A resend of the original request still matches.
    expect(registry.record(decision(), { now: NOW }).created).toBe(false);
  });

  it("snapshots decisions and revocations for persistence", () => {
    const registry = new ApprovalRegistry();
    registry.record(decision(), { now: NOW });
    registry.revoke("other");
    const snapshot = registry.snapshot();
    expect(snapshot.decisions).toHaveLength(1);
    expect(snapshot.revoked).toEqual(["other"]);
    const [snapshotted] = snapshot.decisions;
    if (!snapshotted) throw new Error("expected a decision");
    snapshotted.decision = "rejected";
    expect(registry.resolve(keyOf(decision()), NOW).state).toBe("approved");
  });

  it("feeds the lifecycle: R1 activates, R2 needs a human proof", () => {
    const record = (overrides: Partial<SkillVersionRecord> = {}): SkillVersionRecord => ({
      id: "sk_a",
      lineageId: "lin_a",
      name: "pdf",
      version: 3,
      status: "pending_approval",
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
    });
    const context = (approval: ApprovalDecision) => ({
      actor: { type: "human" as const, id: approval.approverPrincipalId },
      reason: "activate",
      now: "2026-12-23T00:00:00.000Z",
      approval: toApprovalBinding(approval),
    });

    const r1 = decision();
    expect(transition(record(), "active", context(r1)).ok).toBe(true);

    const r2 = decision({
      target: target({ risk: "R2" }),
      humanProofId: "proof-1",
    });
    expect(transition(record({ risk: "R2" }), "active", context(r2)).ok).toBe(true);
    const { humanProofId, ...noProof } = r2;
    expect(humanProofId).toBeDefined();
    expect(transition(record({ risk: "R2" }), "active", context(noProof)).ok).toBe(false);
  });
});

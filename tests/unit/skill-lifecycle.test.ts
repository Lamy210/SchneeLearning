import { describe, expect, it } from "vitest";
import {
  isAllowedTransition,
  MemorySkillStore,
  replaceActive,
  TRANSITION_RULES,
  type TransitionContext,
  transition,
  transitionRule,
} from "../../src/skill/lifecycle.js";
import {
  type ApprovalBinding,
  computeArtifactDigest,
  computeContentHash,
  computeManifestDigest,
  type SkillVersionRecord,
} from "../../src/skill/record.js";

const MANIFEST = "m".repeat(64);
const ctx: TransitionContext = { actor: { type: "human", id: "user-1" }, reason: "test" };

function record(overrides: Partial<SkillVersionRecord> = {}): SkillVersionRecord {
  return {
    id: "sk_1",
    lineageId: "lin_1",
    name: "pdf-processing",
    version: 1,
    status: "pending_approval",
    statusVersion: 1,
    approvalEpoch: 3,
    contentHash: "c".repeat(64),
    manifestDigest: MANIFEST,
    classification: "D1",
    risk: "R1",
    capabilities: [],
    scopeKey: "org-a__repo-a",
    appliesWhen: [],
    notAppliesWhen: [],
    requires: [],
    conflictsWith: [],
    generatedByPrincipalId: "agent-1",
    history: [],
    ...overrides,
  };
}

function approval(overrides: Partial<ApprovalBinding> = {}): ApprovalBinding {
  return {
    approvalId: "ap_1",
    subjectId: "sk_1",
    subjectVersion: 1,
    contentHash: "c".repeat(64),
    risk: "R1",
    manifestDigest: MANIFEST,
    approvalEpoch: 3,
    expiresAt: "2099-01-01T00:00:00.000Z",
    approverPrincipalId: "user-1",
    approverRole: "approver",
    ...overrides,
  };
}

describe("skill lifecycle", () => {
  it("activates with a valid approval without bumping the epoch", () => {
    const result = transition(record(), "active", { ...ctx, approval: approval() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.status).toBe("active");
    expect(result.record.statusVersion).toBe(2);
    expect(result.record.approvalEpoch).toBe(3);
    expect(result.record.history).toHaveLength(1);
  });

  it("rejects illegal transitions", () => {
    const revoked = record({ status: "revoked" });
    expect(transition(revoked, "active", { ...ctx, approval: approval() }).ok).toBe(false);
    expect(isAllowedTransition("revoked", "active")).toBe(false);
    expect(isAllowedTransition("deprecated", "revoked")).toBe(true);
    expect(isAllowedTransition("deprecated", "active")).toBe(false);
  });

  it("rejects stale writers (CAS)", () => {
    const result = transition(record(), "active", { ...ctx, approval: approval() }, 99);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("stale");
  });

  it("rejects an approval bound to another manifest or epoch", () => {
    const wrongManifest = transition(record(), "active", {
      ...ctx,
      approval: approval({ manifestDigest: "x".repeat(64) }),
    });
    const wrongEpoch = transition(record(), "active", {
      ...ctx,
      approval: approval({ approvalEpoch: 2 }),
    });
    expect(wrongManifest.ok).toBe(false);
    expect(wrongEpoch.ok).toBe(false);
  });

  it("rejects an expired approval", () => {
    const result = transition(record(), "active", {
      ...ctx,
      approval: approval({ expiresAt: "2000-01-01T00:00:00.000Z" }),
    });
    expect(result.ok).toBe(false);
  });

  it("rejects self approval", () => {
    const result = transition(record(), "active", {
      ...ctx,
      approval: approval({ approverPrincipalId: "agent-1" }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("separation");
  });

  it("requires a human proof for R2 and separates reviewer/approver", () => {
    const noProof = transition(record({ risk: "R2" }), "active", {
      ...ctx,
      approval: approval({ risk: "R2" }),
    });
    expect(noProof.ok).toBe(false);

    const samePerson = transition(record({ risk: "R2", lastReviewerId: "user-1" }), "active", {
      ...ctx,
      approval: approval({ risk: "R2", humanProofId: "hap_1" }),
    });
    expect(samePerson.ok).toBe(false);
    if (samePerson.ok) return;
    expect(samePerson.code).toBe("separation");

    const okProof = transition(record({ risk: "R2", lastReviewerId: "reviewer-2" }), "active", {
      ...ctx,
      approval: approval({ risk: "R2", humanProofId: "hap_1" }),
    });
    expect(okProof.ok).toBe(true);
  });

  it("bumps the epoch on quarantine so the old approval cannot reactivate", () => {
    const quarantined = transition(record({ status: "active" }), "quarantined", {
      actor: { type: "security", id: "sec-1" },
      reason: "incident",
    });
    expect(quarantined.ok).toBe(true);
    if (!quarantined.ok) return;
    expect(quarantined.record.approvalEpoch).toBe(4);
    const reactivate = transition(quarantined.record, "active", {
      ...ctx,
      approval: approval(),
    });
    expect(reactivate.ok).toBe(false);

    const fresh = transition(quarantined.record, "active", {
      ...ctx,
      approval: approval({ approvalEpoch: 4, approvalId: "ap_2" }),
    });
    expect(fresh.ok).toBe(true);
  });

  it("replaces an active skill atomically", () => {
    const previous = record({ id: "sk_old", status: "active", statusVersion: 5 });
    const next = record({ id: "sk_new", version: 2 });
    const result = replaceActive(
      previous,
      next,
      { ...ctx, approval: approval({ subjectId: "sk_new", subjectVersion: 2 }) },
      previous.statusVersion,
      next.statusVersion,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.previous.status).toBe("superseded");
    expect(result.result.next.status).toBe("active");
  });

  it("rejects replacement across lineages", () => {
    const previous = record({ id: "sk_old", status: "active" });
    const next = record({ id: "sk_new", lineageId: "lin_2" });
    const result = replaceActive(
      previous,
      next,
      { ...ctx, approval: approval({ subjectId: "sk_new", subjectVersion: 2 }) },
      previous.statusVersion,
      next.statusVersion,
    );
    expect(result.ok).toBe(false);
  });
});

describe("skill store", () => {
  it("rejects the losing writer with compare-and-swap", () => {
    const store = new MemorySkillStore();
    const initial = record({ status: "pending_approval", statusVersion: 1 });
    expect(store.save(initial, 0)).toBe(true);
    const snapshotA = store.get("sk_1");
    const snapshotB = store.get("sk_1");
    if (!snapshotA || !snapshotB) throw new Error("expected records");
    const a = transition(snapshotA, "active", { ...ctx, approval: approval() });
    const b = transition(snapshotB, "active", { ...ctx, approval: approval() });
    if (!a.ok || !b.ok) throw new Error("expected transitions");
    expect(store.save(a.record, snapshotA.statusVersion)).toBe(true);
    expect(store.save(b.record, snapshotB.statusVersion)).toBe(false);
  });
});

describe("transition table", () => {
  it("lists each pair once with actors, guards and effects", () => {
    const pairs = TRANSITION_RULES.map((rule) => `${rule.from}->${rule.to}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    expect(transitionRule("pending_approval", "active")).toEqual(
      expect.objectContaining({
        actors: ["human", "agent", "policy"],
        guards: ["actorIsApprover", "r2HumanActor", "approval"],
      }),
    );
    expect(transitionRule("active", "revoked")?.effects).toEqual(["invalidateApprovals"]);
    expect(transitionRule("revoked", "active")).toBeUndefined();
    expect(isAllowedTransition("revoked", "active")).toBe(false);
  });

  it("keeps the security invariants of the table", () => {
    const expected = [
      "active->deprecated",
      "active->quarantined",
      "active->revoked",
      "active->superseded",
      "candidate->validating",
      "captured->candidate",
      "captured->quarantined",
      "deprecated->archived",
      "deprecated->quarantined",
      "deprecated->revoked",
      "pending_approval->active",
      "pending_approval->rejected",
      "pending_review->candidate",
      "pending_review->pending_approval",
      "quarantined->active",
      "quarantined->candidate",
      "quarantined->revoked",
      "rejected->archived",
      "revoked->archived",
      "superseded->archived",
      "validating->candidate",
      "validating->pending_review",
      "validating->rejected",
    ];
    const pairs = TRANSITION_RULES.map((rule) => `${rule.from}->${rule.to}`);
    expect(new Set(pairs)).toEqual(new Set(expected));
    for (const rule of TRANSITION_RULES) {
      const label = `${rule.from}->${rule.to}`;
      const guards = rule.guards ?? [];
      const effects = rule.effects ?? [];
      if (rule.to === "active") {
        expect(guards, label).toEqual(
          expect.arrayContaining(["actorIsApprover", "r2HumanActor", "approval"]),
        );
      }
      // Approvals are invalidated exactly when a skill leaves the active set.
      expect(effects.includes("invalidateApprovals"), label).toBe(
        rule.to === "quarantined" || rule.to === "revoked",
      );
    }
    expect(transitionRule("pending_review", "pending_approval")?.effects).toEqual([
      "recordReviewer",
    ]);
    // Rows are frozen: nothing can desync the exported table from the lookup.
    expect(Object.isFrozen(TRANSITION_RULES)).toBe(true);
    expect(Object.isFrozen(TRANSITION_RULES[0])).toBe(true);
  });
});

describe("skill manifest", () => {
  it("pins the canonical encoding", () => {
    const files = [
      { path: "SKILL.md", sha256: "a".repeat(64), mode: 0o644 },
      { path: "scripts/run.ts", sha256: "b".repeat(64), mode: 0o755 },
    ];
    expect(computeContentHash(files)).toBe(
      "8edcdf7152987b1f61ad6b8c0e8c1aec7fa2e59e339d68cbb5417e7ce2141989",
    );
    const [first, second] = files;
    if (!first || !second) throw new Error("fixture");
    // mode is part of the identity
    expect(computeContentHash([{ ...first, mode: 0o600 }, second])).not.toBe(
      computeContentHash(files),
    );
    // Without the length prefix these two artifacts would encode identically:
    // "a\0b\01\nc\0d\02" is both two entries and one crafted path.
    const twoFiles = [
      { path: "a", sha256: "b", mode: 1 },
      { path: "c", sha256: "d", mode: 2 },
    ];
    const crafted = [{ path: "a\u0000b\u00001\nc", sha256: "d", mode: 2 }];
    expect(computeContentHash(twoFiles)).not.toBe(computeContentHash(crafted));
    // Duplicate paths still have a total order.
    const duplicateA = [
      { path: "x", sha256: "b", mode: 1 },
      { path: "x", sha256: "a", mode: 2 },
    ];
    expect(computeContentHash(duplicateA)).toBe(computeContentHash([...duplicateA].reverse()));
  });

  it("hashes the canonical artifact content without the lineage", () => {
    const files = [
      { path: "SKILL.md", sha256: "a", mode: 420 },
      { path: "scripts/run.ts", sha256: "b", mode: 420 },
    ];
    expect(computeContentHash(files)).toBe(computeContentHash([...files].reverse()));
    expect(computeContentHash(files)).not.toBe(computeContentHash(files.slice(0, 1)));
    // The artifact digest is the same content bound to a lineage.
    expect(computeArtifactDigest(files, "lin_1")).not.toBe(computeArtifactDigest(files, "lin_2"));
  });

  it("is deterministic and independent of file order", () => {
    const a = computeArtifactDigest(
      [
        { path: "SKILL.md", sha256: "a", mode: 420 },
        { path: "scripts/run.ts", sha256: "b", mode: 420 },
      ],
      "lin_1",
    );
    const b = computeArtifactDigest(
      [
        { path: "scripts/run.ts", sha256: "b", mode: 420 },
        { path: "SKILL.md", sha256: "a", mode: 420 },
      ],
      "lin_1",
    );
    expect(a).toBe(b);
  });

  it("changes when governance changes", () => {
    const base = {
      scopeKey: "org-a__repo-a",
      classification: "D1" as const,
      risk: "R1" as const,
      capabilities: [],
      appliesWhen: [],
      notAppliesWhen: [],
      requires: [],
      conflictsWith: [],
      revocationRefs: [],
    };
    const one = computeManifestDigest("art", base, "lin_1");
    expect(
      computeManifestDigest("art", { ...base, capabilities: ["run-scripts"] }, "lin_1"),
    ).not.toBe(one);
    expect(computeManifestDigest("art", { ...base, risk: "R2" }, "lin_1")).not.toBe(one);
    expect(computeManifestDigest("art", base, "lin_2")).not.toBe(one);
  });
});

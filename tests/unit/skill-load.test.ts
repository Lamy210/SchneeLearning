import { describe, expect, it } from "vitest";
import { type CurrentSkillState, revalidateExecutableSkill } from "../../src/skill/load.js";
import type { ApprovalBinding, SkillVersionRecord } from "../../src/skill/record.js";

const NOW = "2026-12-23T00:00:00.000Z";

function record(overrides: Partial<SkillVersionRecord> = {}): SkillVersionRecord {
  return {
    id: "sk_a",
    lineageId: "lin_a",
    name: "pdf",
    version: 3,
    status: "active",
    statusVersion: 5,
    approvalEpoch: 2,
    contentHash: "a".repeat(64),
    manifestDigest: "b".repeat(64),
    classification: "D1",
    risk: "R1",
    capabilities: ["file-read"],
    scopeKey: "org-a__repo-a",
    appliesWhen: ["pdf"],
    notAppliesWhen: [],
    requires: [],
    conflictsWith: [],
    generatedByPrincipalId: "agent-1",
    lastReviewerId: "human-1",
    history: [],
    ...overrides,
  };
}

function approval(overrides: Partial<ApprovalBinding> = {}): ApprovalBinding {
  const skill = record();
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
    ...overrides,
  };
}

function current(overrides: Partial<CurrentSkillState> = {}): CurrentSkillState {
  return { record: record(), approval: approval(), ...overrides };
}

const delivered = {
  id: "sk_a",
  version: 3,
  contentHash: "a".repeat(64),
  approvalEpoch: 2,
};

const authorized = () => true;

describe("executable skill revalidation (SKL-012)", () => {
  it("allows a current, approved and authorized skill", () => {
    expect(
      revalidateExecutableSkill({
        delivered,
        current: current(),
        isAuthorized: authorized,
        artifactHash: delivered.contentHash,
        now: NOW,
      }),
    ).toEqual({ ok: true, reasons: [] });
  });

  it("fails closed when the skill is gone", () => {
    expect(
      revalidateExecutableSkill({ delivered, current: undefined, isAuthorized: authorized }),
    ).toEqual({ ok: false, reasons: ["skill is no longer in the registry"] });
  });

  it("blocks revoked skills and changed identity since delivery", () => {
    const result = revalidateExecutableSkill({
      delivered,
      current: current({
        record: record({
          status: "revoked",
          version: 4,
          contentHash: "c".repeat(64),
          approvalEpoch: 3,
        }),
      }),
      isAuthorized: authorized,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        "status revoked",
        "version changed since delivery",
        "content changed since delivery",
        "approval epoch changed",
      ]),
    );
  });

  it("blocks missing, expired, mismatched approvals", () => {
    const missing = revalidateExecutableSkill({
      delivered,
      current: current({ approval: undefined }),
      isAuthorized: authorized,
      now: NOW,
    });
    expect(missing.reasons).toContain("missing approval");

    const expired = revalidateExecutableSkill({
      delivered,
      current: current({ approval: approval({ expiresAt: "2026-12-01T00:00:00.000Z" }) }),
      isAuthorized: authorized,
      now: NOW,
    });
    expect(expired.reasons).toContain("approval expired");

    const rebound = revalidateExecutableSkill({
      delivered,
      current: current({ approval: approval({ subjectVersion: 2 }) }),
      isAuthorized: authorized,
      now: NOW,
    });
    expect(rebound.reasons).toContain("approval version");
  });

  it("blocks unauthorized principals and changed artifacts", () => {
    const result = revalidateExecutableSkill({
      delivered,
      current: current(),
      isAuthorized: () => false,
      artifactHash: "d".repeat(64),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual([
      "artifact on disk does not match the approved content",
      "unauthorized",
    ]);
  });
});

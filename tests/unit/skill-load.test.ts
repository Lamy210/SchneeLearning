import { describe, expect, it } from "vitest";
import { type CurrentSkillState, revalidateExecutableSkill } from "../../src/skill/load.js";
import {
  type ApprovalBinding,
  approvalBindingMismatch,
  type SkillVersionRecord,
} from "../../src/skill/record.js";

const NOW = "2026-12-23T00:00:00.000Z";
const NOW_MS = Date.parse(NOW);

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
  manifestDigest: "b".repeat(64),
  approvalEpoch: 2,
};

const authorized = () => true;
const skillFileHash = delivered.contentHash;

describe("executable skill revalidation (SKL-012)", () => {
  it("allows a current, approved and authorized skill", () => {
    expect(
      revalidateExecutableSkill({
        delivered,
        current: current(),
        isAuthorized: authorized,
        skillFileHash,
        now: NOW,
      }),
    ).toEqual({ ok: true, reasons: [] });
  });

  it("fails closed when the skill is gone", () => {
    expect(
      revalidateExecutableSkill({
        delivered,
        current: undefined,
        isAuthorized: authorized,
        skillFileHash,
      }),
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
          manifestDigest: "d".repeat(64),
          approvalEpoch: 3,
        }),
      }),
      isAuthorized: authorized,
      skillFileHash,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        "status revoked",
        "version changed since delivery",
        "content changed since delivery",
        "manifest changed since delivery",
        "approval epoch changed",
      ]),
    );
  });

  it("blocks a changed id and a governance revocation", () => {
    const result = revalidateExecutableSkill({
      delivered,
      current: current({ record: record({ id: "sk_other" }) }),
      isAuthorized: authorized,
      governanceState: "revoked",
      skillFileHash,
      now: NOW,
    });
    expect(result.reasons).toEqual(
      expect.arrayContaining(["skill id changed", "revoked by governance"]),
    );
  });

  it("blocks missing, expired, mismatched approvals and an unparsable clock", () => {
    const missing = revalidateExecutableSkill({
      delivered,
      current: current({ approval: undefined }),
      isAuthorized: authorized,
      skillFileHash,
      now: NOW,
    });
    expect(missing.reasons).toContain("missing approval");

    const expired = revalidateExecutableSkill({
      delivered,
      current: current({ approval: approval({ expiresAt: "2026-12-01T00:00:00.000Z" }) }),
      isAuthorized: authorized,
      skillFileHash,
      now: NOW,
    });
    expect(expired.reasons).toContain("approval expired");

    const rebound = revalidateExecutableSkill({
      delivered,
      current: current({ approval: approval({ subjectVersion: 2 }) }),
      isAuthorized: authorized,
      skillFileHash,
      now: NOW,
    });
    expect(rebound.reasons).toContain("approval version");

    // An unparsable clock must not silently skip the expiry check.
    const badClock = revalidateExecutableSkill({
      delivered,
      current: current({
        approval: approval({ subjectVersion: 2, expiresAt: "2026-12-01T00:00:00.000Z" }),
      }),
      isAuthorized: authorized,
      skillFileHash,
      now: "not-a-date",
    });
    expect(badClock.ok).toBe(false);
    expect(badClock.reasons).toEqual(expect.arrayContaining(["invalid clock", "approval version"]));
  });

  it("blocks unauthorized principals, changed artifacts and unreadable artifacts", () => {
    const result = revalidateExecutableSkill({
      delivered,
      current: current(),
      isAuthorized: () => false,
      skillFileHash: "d".repeat(64),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual([
      "artifact on disk does not match the approved content",
      "unauthorized",
    ]);

    const unreadable = revalidateExecutableSkill({
      delivered,
      current: current(),
      isAuthorized: authorized,
      skillFileHash: undefined,
      now: NOW,
    });
    expect(unreadable.reasons).toContain("skill file hash unavailable");
  });
});

describe("approval binding", () => {
  it("reports the first field that does not bind the record", () => {
    const skill = record();
    const base = approval();
    expect(approvalBindingMismatch(skill, base, NOW_MS)).toBeUndefined();
    expect(approvalBindingMismatch(skill, { ...base, subjectId: "sk_x" }, NOW_MS)).toBe(
      "approval subject",
    );
    expect(approvalBindingMismatch(skill, { ...base, subjectVersion: 2 }, NOW_MS)).toBe(
      "approval version",
    );
    expect(approvalBindingMismatch(skill, { ...base, contentHash: "c".repeat(64) }, NOW_MS)).toBe(
      "approval content",
    );
    expect(
      approvalBindingMismatch(skill, { ...base, manifestDigest: "d".repeat(64) }, NOW_MS),
    ).toBe("approval manifest");
    expect(approvalBindingMismatch(skill, { ...base, approvalEpoch: 1 }, NOW_MS)).toBe(
      "approval epoch",
    );
    expect(approvalBindingMismatch(skill, { ...base, risk: "R2" }, NOW_MS)).toBe("approval risk");
    expect(
      approvalBindingMismatch(skill, { ...base, expiresAt: "2026-12-01T00:00:00.000Z" }, NOW_MS),
    ).toBe("approval expired");
    // An unparsable expiry fails closed as expired.
    expect(approvalBindingMismatch(skill, { ...base, expiresAt: "soon" }, NOW_MS)).toBe(
      "approval expired",
    );
    // So does an unparsable clock.
    expect(approvalBindingMismatch(skill, base, Number.NaN)).toBe("approval expired");
  });
});

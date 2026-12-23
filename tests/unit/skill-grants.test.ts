import { describe, expect, it } from "vitest";
import {
  type CapabilityGrant,
  canExecute,
  effectiveCapabilities,
  type SkillCapability,
  validateGrant,
} from "../../src/skill/grants.js";

const NOW = new Date("2026-12-23T00:00:00.000Z");

const skill = {
  id: "sk_a",
  version: 3,
  manifestDigest: "b".repeat(64),
  capabilities: ["read-files", "run-scripts"],
};

function grant(overrides: Partial<CapabilityGrant> = {}): CapabilityGrant {
  return {
    grantId: "gr_1",
    subjectId: skill.id,
    subjectVersion: skill.version,
    manifestDigest: skill.manifestDigest,
    capabilities: ["run-scripts"],
    granteePrincipalId: "agent-1",
    grantedByPrincipalId: "human-1",
    grantedAt: "2026-12-20T00:00:00.000Z",
    expiresAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("skill capability grants (SKILL-INV-12)", () => {
  it("grants nothing by default", () => {
    expect(effectiveCapabilities(skill, [], { now: NOW })).toEqual([]);
    expect(canExecute(skill, [], ["run-scripts"], { now: NOW })).toEqual({
      ok: false,
      reasons: ["capability run-scripts is not granted"],
    });
  });

  it("accepts a valid grant and unions valid grants", () => {
    expect(validateGrant(grant(), skill, { now: NOW })).toEqual({ ok: true, reasons: [] });
    expect(
      effectiveCapabilities(
        skill,
        [grant(), grant({ grantId: "gr_2", capabilities: ["read-files"] })],
        { now: NOW },
      ),
    ).toEqual(["read-files", "run-scripts"]);
    expect(canExecute(skill, [grant()], ["run-scripts"], { now: NOW })).toEqual({
      ok: true,
      reasons: [],
    });
  });

  it("rejects expired grants and an unparsable clock", () => {
    const expired = grant({ expiresAt: "2026-12-01T00:00:00.000Z" });
    expect(validateGrant(expired, skill, { now: NOW }).reasons).toContain(
      "grant has expired or is invalid",
    );
    expect(validateGrant(grant(), skill, { now: new Date("invalid") }).ok).toBe(false);
    // Exactly at expiry it is no longer valid.
    expect(validateGrant(grant(), skill, { now: new Date("2027-01-01T00:00:00.000Z") }).ok).toBe(
      false,
    );
  });

  it("binds grants to the subject and manifest", () => {
    expect(validateGrant(grant({ subjectId: "sk_b" }), skill, { now: NOW }).reasons).toContain(
      "grant is bound to another subject",
    );
    expect(validateGrant(grant({ subjectVersion: 2 }), skill, { now: NOW }).ok).toBe(false);
    expect(
      validateGrant(grant({ manifestDigest: "c".repeat(64) }), skill, { now: NOW }).reasons,
    ).toContain("grant is bound to a different manifest");
  });

  it("cannot widen what the skill requested and refuses unknown capabilities", () => {
    expect(
      validateGrant(grant({ capabilities: ["network"] }), skill, { now: NOW }).reasons,
    ).toContain("capability network was not requested by the skill");
    expect(
      validateGrant(grant({ capabilities: ["future"] as unknown as SkillCapability[] }), skill, {
        now: NOW,
      }).reasons,
    ).toContain("unknown capability future");
  });

  it("requires a grantor distinct from the grantee", () => {
    expect(
      validateGrant(grant({ granteePrincipalId: "human-1" }), skill, { now: NOW }).reasons,
    ).toContain("grantor must differ from grantee");
  });

  it("never executes with an unrequested capability", () => {
    const result = canExecute(skill, [grant()], ["run-scripts", "network"], { now: NOW });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(["capability network is not granted"]);
  });
});

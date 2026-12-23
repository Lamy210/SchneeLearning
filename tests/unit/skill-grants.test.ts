import { describe, expect, it } from "vitest";
import {
  type CapabilityGrant,
  canExecute,
  effectiveCapabilities,
  type GrantOptions,
  SKILL_CAPABILITIES,
  type SkillCapability,
  validateGrant,
} from "../../src/skill/grants.js";

const NOW = new Date("2026-12-23T00:00:00.000Z");
const options: GrantOptions = { now: NOW, isGrantorAuthorized: () => true };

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
    expect(effectiveCapabilities(skill, [], "agent-1", options)).toEqual([]);
    expect(canExecute(skill, [], ["run-scripts"], "agent-1", options)).toEqual({
      ok: false,
      reasons: ["capability run-scripts is not granted"],
    });
    // Nothing requested is nothing to grant.
    expect(canExecute(skill, [], [], "agent-1", options)).toEqual({ ok: true, reasons: [] });
  });

  it("accepts a valid grant and unions valid grants", () => {
    expect(validateGrant(grant(), skill, options)).toEqual({ ok: true, reasons: [] });
    expect(
      effectiveCapabilities(
        skill,
        [grant(), grant({ grantId: "gr_2", capabilities: ["read-files"] })],
        "agent-1",
        options,
      ),
    ).toEqual(["read-files", "run-scripts"]);
    expect(canExecute(skill, [grant()], ["run-scripts"], "agent-1", options)).toEqual({
      ok: true,
      reasons: [],
    });
  });

  it("only counts grants issued to the executing principal", () => {
    expect(effectiveCapabilities(skill, [grant()], "agent-2", options)).toEqual([]);
    expect(canExecute(skill, [grant()], ["run-scripts"], "agent-2", options).ok).toBe(false);
  });

  it("rejects expired grants, bad windows and an unparsable clock", () => {
    expect(
      validateGrant(
        grant({ grantedAt: "2026-11-01T00:00:00.000Z", expiresAt: "2026-12-01T00:00:00.000Z" }),
        skill,
        options,
      ).reasons,
    ).toContain("grant has expired or is invalid");
    // Exactly at expiry it is no longer valid.
    expect(
      validateGrant(grant(), skill, { ...options, now: new Date("2027-01-01T00:00:00.000Z") }).ok,
    ).toBe(false);
    expect(validateGrant(grant(), skill, { ...options, now: new Date("invalid") }).ok).toBe(false);
    expect(validateGrant(grant({ expiresAt: "never" }), skill, options).reasons).toContain(
      "grant has an invalid validity window",
    );
    expect(
      validateGrant(grant({ grantedAt: "2027-02-01T00:00:00.000Z" }), skill, options).reasons,
    ).toContain("grant has an invalid validity window");
    expect(
      validateGrant(grant({ grantedAt: "2026-12-30T00:00:00.000Z" }), skill, options).reasons,
    ).toContain("grant is from the future");
  });

  it("binds grants to the subject and manifest", () => {
    expect(validateGrant(grant({ subjectId: "sk_b" }), skill, options).reasons).toContain(
      "grant is bound to another subject",
    );
    expect(validateGrant(grant({ subjectVersion: 2 }), skill, options).ok).toBe(false);
    expect(
      validateGrant(grant({ manifestDigest: "c".repeat(64) }), skill, options).reasons,
    ).toContain("grant is bound to a different manifest");
  });

  it("cannot widen what the skill requested and refuses unknown capabilities", () => {
    expect(validateGrant(grant({ capabilities: ["network"] }), skill, options).reasons).toContain(
      "capability network was not requested by the skill",
    );
    expect(
      validateGrant(
        grant({ capabilities: ["future"] as unknown as SkillCapability[] }),
        skill,
        options,
      ).reasons,
    ).toContain("unknown capability future");
    expect(canExecute(skill, [grant()], ["future"], "agent-1", options).reasons).toContain(
      "unknown capability future",
    );
  });

  it("requires a distinct, authorized grantor", () => {
    expect(
      validateGrant(grant({ granteePrincipalId: "human-1" }), skill, options).reasons,
    ).toContain("grantor must differ from grantee");
    expect(
      validateGrant(grant(), skill, { ...options, isGrantorAuthorized: () => false }).reasons,
    ).toContain("grantor is not authorized to grant");
  });

  it("rejects a grant as a whole when one part is invalid", () => {
    const mixed = [
      grant(),
      grant({
        grantId: "gr_2",
        capabilities: ["read-files"],
        expiresAt: "2026-12-01T00:00:00.000Z",
      }),
      grant({
        grantId: "gr_3",
        capabilities: ["read-files", "read-files"],
        granteePrincipalId: "agent-2",
      }),
    ];
    expect(effectiveCapabilities(skill, mixed, "agent-1", options)).toEqual(["run-scripts"]);
    expect(effectiveCapabilities(skill, mixed, "agent-2", options)).toEqual(["read-files"]);
    expect(SKILL_CAPABILITIES).toContain("network");
  });
});

import type { SkillVersionRecord } from "./record.js";

/** Documented capability vocabulary (data-contracts §8). Unknown values are refused. */
export const SKILL_CAPABILITIES = [
  "read-files",
  "write-files",
  "run-scripts",
  "network",
  "spawn-agents",
] as const;

export type SkillCapability = (typeof SKILL_CAPABILITIES)[number];

const KNOWN_CAPABILITIES: ReadonlySet<string> = new Set(SKILL_CAPABILITIES);

/**
 * Enforcement projection of a governance ScopeGrant (data-contracts §8): the
 * granted actions (capabilities), the grantee and grantor, and the expiry. The
 * authoritative record with its approval chain lives in governance; this is
 * what execution checks. Delegated grants (`parentGrantId`) are not
 * implemented yet.
 */
export interface CapabilityGrant {
  grantId: string;
  subjectId: string;
  subjectVersion: number;
  manifestDigest: string;
  capabilities: SkillCapability[];
  granteePrincipalId: string;
  grantedByPrincipalId: string;
  grantedAt: string;
  expiresAt: string;
}

export interface GrantOptions {
  /** Defaults to the current time; an unparsable clock fails closed. */
  now?: Date;
  /**
   * Resolved authority check: may this grantor grant these capabilities to
   * this grantee? Grants are not an authority source by themselves
   * (security-model: execution grants belong to users/administrators).
   */
  isGrantorAuthorized: (grant: CapabilityGrant) => boolean;
}

export interface GrantValidation {
  ok: boolean;
  reasons: string[];
}

type GrantSubject = Pick<SkillVersionRecord, "id" | "version" | "manifestDigest" | "capabilities">;

/**
 * Validates one grant against the current skill. A grant is rejected as a
 * whole when any part is invalid (fail closed) rather than partially applied.
 * An unparsable clock, window or expiry fails closed.
 */
export function validateGrant(
  grant: CapabilityGrant,
  skill: GrantSubject,
  options: GrantOptions,
): GrantValidation {
  const reasons: string[] = [];
  const nowMs = (options.now ?? new Date()).getTime();
  if (grant.granteePrincipalId.length === 0) reasons.push("grantee is missing");
  if (grant.grantedByPrincipalId.length === 0) reasons.push("grantor is missing");
  if (grant.subjectId !== skill.id || grant.subjectVersion !== skill.version) {
    reasons.push("grant is bound to another subject");
  }
  if (grant.manifestDigest !== skill.manifestDigest) {
    reasons.push("grant is bound to a different manifest");
  }
  const grantedAt = Date.parse(grant.grantedAt);
  const expiresAt = Date.parse(grant.expiresAt);
  if (Number.isNaN(grantedAt) || Number.isNaN(expiresAt) || expiresAt <= grantedAt) {
    reasons.push("grant has an invalid validity window");
  } else if (Number.isNaN(nowMs) || expiresAt <= nowMs) {
    reasons.push("grant has expired or is invalid");
  } else if (grantedAt > nowMs) {
    reasons.push("grant is from the future");
  }
  for (const capability of grant.capabilities) {
    if (!KNOWN_CAPABILITIES.has(capability)) {
      reasons.push(`unknown capability ${capability}`);
    } else if (!skill.capabilities.includes(capability)) {
      reasons.push(`capability ${capability} was not requested by the skill`);
    }
  }
  if (grant.grantedByPrincipalId === grant.granteePrincipalId) {
    reasons.push("grantor must differ from grantee");
  }
  if (!options.isGrantorAuthorized(grant)) {
    reasons.push("grantor is not authorized to grant");
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * Capabilities that are requested by the skill and validly granted to the
 * executing principal now. The default is none: an approval alone grants
 * nothing (SKILL-INV-12, SKL-009).
 */
export function effectiveCapabilities(
  skill: GrantSubject,
  grants: readonly CapabilityGrant[],
  principalId: string,
  options: GrantOptions,
): SkillCapability[] {
  const effective = new Set<SkillCapability>();
  for (const grant of grants) {
    if (grant.granteePrincipalId !== principalId) continue;
    if (!validateGrant(grant, skill, options).ok) continue;
    for (const capability of grant.capabilities) effective.add(capability);
  }
  return [...effective].sort();
}

/** Execution needs an explicit, valid grant for every requested capability. */
export function canExecute(
  skill: GrantSubject,
  grants: readonly CapabilityGrant[],
  requested: readonly string[],
  principalId: string,
  options: GrantOptions,
): GrantValidation {
  const reasons: string[] = [];
  const unique = [...new Set(requested)].sort();
  for (const capability of unique) {
    if (!KNOWN_CAPABILITIES.has(capability)) reasons.push(`unknown capability ${capability}`);
  }
  const effective = new Set(effectiveCapabilities(skill, grants, principalId, options));
  for (const capability of unique) {
    if (KNOWN_CAPABILITIES.has(capability) && !effective.has(capability as SkillCapability)) {
      reasons.push(`capability ${capability} is not granted`);
    }
  }
  return { ok: reasons.length === 0, reasons };
}

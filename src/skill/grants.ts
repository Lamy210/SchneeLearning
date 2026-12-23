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
 * An explicit grant of some of a skill's requested capabilities to a
 * principal (data-contracts scope-grant). Grants are bound to the manifest
 * digest so a content change invalidates them, and nothing is granted by
 * default (SKILL-INV-12, SKL-009).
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
  /** Set when the grant was delegated from another grant. */
  parentGrantId?: string;
}

export interface GrantValidation {
  ok: boolean;
  reasons: string[];
}

type GrantSubject = Pick<SkillVersionRecord, "id" | "version" | "manifestDigest" | "capabilities">;

/**
 * Validates one grant against the current skill: bound subject and manifest,
 * not expired, only capabilities the skill requested, known vocabulary and a
 * grantor distinct from the grantee. An unparsable clock fails closed.
 */
export function validateGrant(
  grant: CapabilityGrant,
  skill: GrantSubject,
  options: { now?: Date } = {},
): GrantValidation {
  const reasons: string[] = [];
  const nowMs = (options.now ?? new Date()).getTime();
  if (grant.subjectId !== skill.id || grant.subjectVersion !== skill.version) {
    reasons.push("grant is bound to another subject");
  }
  if (grant.manifestDigest !== skill.manifestDigest) {
    reasons.push("grant is bound to a different manifest");
  }
  const expiresAt = Date.parse(grant.expiresAt);
  if (Number.isNaN(nowMs) || Number.isNaN(expiresAt) || expiresAt <= nowMs) {
    reasons.push("grant has expired or is invalid");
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
  return { ok: reasons.length === 0, reasons };
}

/**
 * Capabilities that are both requested by the skill and validly granted now.
 * The default is none: an approval alone grants nothing.
 */
export function effectiveCapabilities(
  skill: GrantSubject,
  grants: readonly CapabilityGrant[],
  options: { now?: Date } = {},
): SkillCapability[] {
  const effective = new Set<SkillCapability>();
  for (const grant of grants) {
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
  options: { now?: Date } = {},
): GrantValidation {
  const effective = new Set(effectiveCapabilities(skill, grants, options));
  const reasons = [...new Set(requested)]
    .filter((capability) => !effective.has(capability as SkillCapability))
    .map((capability) => `capability ${capability} is not granted`);
  return { ok: reasons.length === 0, reasons };
}

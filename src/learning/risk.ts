export type RiskLevel = "R0" | "R1" | "R2";

export const RISK_POLICY_VERSION = "1.0.0";
export const SKILL_DECISION_POLICY_VERSION = "1.0.0";

export type RiskScope = "file" | "component" | "repository" | "organization";

export interface RiskInput {
  /** Kind of the strongest supporting claim. */
  basis: "fact" | "inference" | "hypothesis";
  /** A hypothesis counts as fact-equivalent only once verified. */
  basisVerified?: boolean;
  scope: RiskScope;
  isSkill?: boolean;
  isConstraint?: boolean;
  hasExecutableContent?: boolean;
  usesNetwork?: boolean;
  changesPolicy?: boolean;
  origin?: "local" | "external";
  /** Callers must decide explicitly; unknown impact defaults to R2. */
  impactKnown: boolean;
  hasUnresolvedContradiction?: boolean;
}

export interface RiskAssessment {
  risk: RiskLevel;
  reasons: string[];
  policyVersion: string;
  /** R0 still needs an independent deterministic re-check before activation. */
  independentCheckRequired: boolean;
  autoApprovable: boolean;
}

/**
 * Conservative risk assignment (LEARN-088, LEARN-090). R0 is only possible for
 * deterministic, local, non-executable knowledge at component scope or below.
 */
export function assessRisk(input: RiskInput): RiskAssessment {
  const reasons: string[] = [];
  const deterministic =
    input.basis === "fact" || (input.basis === "hypothesis" && input.basisVerified === true);

  if (!input.impactKnown) reasons.push("impact unknown");
  if (input.hasExecutableContent) reasons.push("executable content");
  if (input.usesNetwork) reasons.push("network access");
  if (input.changesPolicy) reasons.push("policy change");
  if (input.scope === "repository" || input.scope === "organization") {
    reasons.push(`${input.scope} scope`);
  }

  const hardR2 = reasons.length > 0;
  if (!hardR2) {
    if (!deterministic) reasons.push(`${input.basis} basis only`);
    if (input.isSkill) reasons.push("skill");
    if (input.isConstraint) reasons.push("constraint");
    if (input.origin === "external") reasons.push("external origin");
    if (input.hasUnresolvedContradiction) reasons.push("unresolved contradiction");
  }

  const risk: RiskLevel = hardR2 ? "R2" : reasons.length > 0 ? "R1" : "R0";
  const autoApprovable =
    risk === "R0" && deterministic && !input.hasUnresolvedContradiction && input.impactKnown;
  return {
    risk,
    reasons,
    policyVersion: RISK_POLICY_VERSION,
    independentCheckRequired: risk === "R0",
    autoApprovable,
  };
}

export interface SkillDecisionInput {
  hasClearTrigger: boolean;
  reusable: boolean;
  executableProcedure: boolean;
  stepCount: number;
}

export interface SkillDecision {
  skillRequired: boolean;
  reason: string;
  policyVersion: string;
}

/** Skill candidates need a clear trigger, reuse and an executable procedure (LEARN-087). */
export function decideSkillRequired(input: SkillDecisionInput): SkillDecision {
  const missing: string[] = [];
  if (!input.hasClearTrigger) missing.push("no clear trigger");
  if (!input.reusable) missing.push("not reusable");
  if (!input.executableProcedure) missing.push("not an executable procedure");
  if (input.stepCount < 2) missing.push("single-step");
  return {
    skillRequired: missing.length === 0,
    reason: missing.length === 0 ? "reusable executable procedure" : missing.join(", "),
    policyVersion: SKILL_DECISION_POLICY_VERSION,
  };
}

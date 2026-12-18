export type FailureCategory = "model" | "spec" | "environment" | "tool" | "knowledge" | "unknown";

export type EvidenceSource = "event" | "diagnostic" | "commit" | "test";

export interface EvidenceRef {
  source: EvidenceSource;
  id: string;
  /** Evidence derived from one origin shares a group and counts once (LEARN-091). */
  sourceGroup: string;
}

export interface FactClaim {
  kind: "fact";
  text: string;
  evidence: readonly EvidenceRef[];
}

export interface InferenceClaim {
  kind: "inference";
  text: string;
  basis: string;
  /** 0..1. */
  confidence: number;
  evidence?: readonly EvidenceRef[];
}

export interface HypothesisClaim {
  kind: "hypothesis";
  text: string;
  verified: false;
  verificationPlan?: string;
}

export type CauseClaim = FactClaim | InferenceClaim | HypothesisClaim;

export interface CauseAnalysis {
  category: FailureCategory;
  /** 0..1; below 1 when the category rests on inference only. */
  categoryConfidence: number;
  /** True when the category is not confirmed by a fact. */
  uncertain: boolean;
  claims: readonly CauseClaim[];
}

export interface FailureSignals {
  environmentFlaky?: boolean;
  toolFailure?: boolean;
  specContradiction?: boolean;
  modelOutputInvalid?: boolean;
  missingKnowledge?: boolean;
}

/**
 * Classifies a failure (LEARN-093). Priority follows how directly the signal
 * identifies the layer; a flaky environment is never turned into a code lesson.
 */
export function classifyFailure(signals: FailureSignals): {
  category: FailureCategory;
  uncertain: boolean;
} {
  if (signals.environmentFlaky) return { category: "environment", uncertain: true };
  if (signals.toolFailure) return { category: "tool", uncertain: false };
  if (signals.specContradiction) return { category: "spec", uncertain: false };
  if (signals.modelOutputInvalid) return { category: "model", uncertain: false };
  if (signals.missingKnowledge) return { category: "knowledge", uncertain: false };
  return { category: "unknown", uncertain: true };
}

/** Returns every contract violation; an empty array means the analysis is well formed. */
export function validateCauseAnalysis(analysis: CauseAnalysis): string[] {
  const problems: string[] = [];
  if (analysis.categoryConfidence < 0 || analysis.categoryConfidence > 1) {
    problems.push("categoryConfidence must be within 0..1");
  }
  if (analysis.uncertain && analysis.categoryConfidence >= 1) {
    problems.push("an uncertain category cannot have confidence 1");
  }
  analysis.claims.forEach((claim, index) => {
    if (claim.kind === "fact") {
      if (claim.evidence.length === 0) problems.push(`fact claim ${index} has no evidence`);
      for (const ref of claim.evidence) {
        if (!ref.id || !ref.sourceGroup)
          problems.push(`fact claim ${index} has an empty evidence ref`);
      }
    } else if (claim.kind === "inference") {
      if (!claim.basis) problems.push(`inference claim ${index} has no basis`);
      if (claim.confidence < 0 || claim.confidence > 1) {
        problems.push(`inference claim ${index} confidence must be within 0..1`);
      }
    } else if (claim.verified !== false) {
      problems.push(`hypothesis claim ${index} must be marked unverified`);
    }
  });
  if (!analysis.uncertain && !analysis.claims.some((claim) => claim.kind === "fact")) {
    problems.push("a certain category requires at least one fact claim");
  }
  return problems;
}

/** Distinct source groups across fact evidence; copies of one source count once. */
export function independentEvidenceCount(analysis: CauseAnalysis): number {
  const groups = new Set<string>();
  for (const claim of analysis.claims) {
    if (claim.kind === "fact") for (const ref of claim.evidence) groups.add(ref.sourceGroup);
  }
  return groups.size;
}

/**
 * Whether the analysis may back an R0/R1 approval on its own: it needs a fact
 * with evidence and a category that is not unknown (LEARN-082).
 */
export function supportsApproval(analysis: CauseAnalysis): boolean {
  if (analysis.category === "unknown") return false;
  if (!analysis.claims.some((claim) => claim.kind === "fact" && claim.evidence.length > 0)) {
    return false;
  }
  return validateCauseAnalysis(analysis).length === 0;
}

/**
 * Confidence never exceeds the original basis, so re-citing generated
 * knowledge cannot amplify it (LEARN-092).
 */
export function capConfidence(claimed: number, originConfidence: number): number {
  return Math.max(0, Math.min(claimed, originConfidence, 1));
}

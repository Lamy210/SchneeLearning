import { sha256 } from "../shared/hash.js";
import type {
  DiagnosticClassification,
  DiagnosticEnvelope,
  DiagnosticSource,
} from "./diagnostic.js";
import type { QualityRule, QualityRuleChange } from "./rules.js";

export interface RuleCandidateEvidence {
  count: number;
  files: string[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface RuleCandidate {
  id: string;
  ruleId: string;
  fingerprint: string;
  source: DiagnosticSource;
  classification: DiagnosticClassification;
  message: string;
  evidence: RuleCandidateEvidence;
  evaluation?: RuleEvaluation;
}

export interface DeriveOptions {
  /** Minimum recurrences before a candidate is worth evaluating (QLR-001). */
  threshold?: number;
  /** Rule ids already enforced by the project configuration. */
  existingRules?: readonly string[];
}

/** Classifications that never become rules: formatting is auto-fixable noise. */
const IGNORED: ReadonlySet<DiagnosticClassification> = new Set(["format-only", "mechanical-lint"]);

/**
 * Turns recurring, not-yet-covered diagnostics into rule candidates
 * (QLR-001). Evidence (fingerprint, count, files) is kept for approval.
 */
export function deriveRuleCandidates(
  diagnostics: readonly DiagnosticEnvelope[],
  options: DeriveOptions = {},
): RuleCandidate[] {
  const threshold = options.threshold ?? 5;
  const existing = new Set((options.existingRules ?? []).filter(Boolean));
  const byFingerprint = new Map<string, DiagnosticEnvelope[]>();
  for (const diagnostic of diagnostics) {
    const group = byFingerprint.get(diagnostic.fingerprint) ?? [];
    group.push(diagnostic);
    byFingerprint.set(diagnostic.fingerprint, group);
  }

  const candidates: RuleCandidate[] = [];
  for (const fingerprint of [...byFingerprint.keys()].sort()) {
    const group = byFingerprint.get(fingerprint) as DiagnosticEnvelope[];
    const first = group[0] as DiagnosticEnvelope;
    const count = group.reduce((total, item) => total + item.occurrence.count, 0);
    if (count < threshold) continue;
    if (IGNORED.has(first.classification)) continue;
    const ruleId = first.ruleId ?? first.code ?? `schnee/${first.classification}`;
    if (existing.has(ruleId)) continue;
    const files = [...new Set(group.flatMap((item) => (item.file ? [item.file] : [])))].sort();
    candidates.push({
      id: `qr_${sha256(`${fingerprint}:${ruleId}`).slice(0, 24)}`,
      ruleId,
      fingerprint,
      source: first.source,
      classification: first.classification,
      message: first.message,
      evidence: {
        count,
        files,
        firstSeenAt: group.map((item) => item.occurrence.firstSeenAt).sort()[0] as string,
        lastSeenAt: group
          .map((item) => item.occurrence.lastSeenAt)
          .sort()
          .at(-1) as string,
      },
    });
  }
  return candidates;
}

export interface RuleEvaluation {
  falsePositiveRate: number;
  matchesExistingRule: boolean;
  runtimeImpactMs: number;
  acceptable: boolean;
  reasons: string[];
}

export interface EvaluateOptions {
  /** Historical matches the new rule would flag, and how many of them are correct code. */
  samples: number;
  falsePositives: number;
  runtimeImpactMs: number;
  existingRules?: readonly string[];
  maxFalsePositiveRate?: number;
  /** Recorded for the approval decision; exceeding it does not auto-reject. */
  maxRuntimeImpactMs?: number;
}

/** Evaluates a candidate before approval (QLR-002). */
export function evaluateRuleCandidate(
  candidate: RuleCandidate,
  options: EvaluateOptions,
): RuleEvaluation {
  const reasons: string[] = [];
  const maxRate = options.maxFalsePositiveRate ?? 0.1;
  const maxRuntime = options.maxRuntimeImpactMs ?? 50;
  const samples = Math.max(0, options.samples);
  const falsePositives = Math.max(0, Math.min(options.falsePositives, samples));
  const falsePositiveRate = samples === 0 ? 1 : falsePositives / samples;
  const matchesExistingRule = (options.existingRules ?? []).includes(candidate.ruleId);

  if (matchesExistingRule) reasons.push("an equivalent rule is already enabled");
  if (falsePositiveRate > maxRate) {
    reasons.push(
      `false positive rate ${falsePositiveRate.toFixed(3)} exceeds ${maxRate.toFixed(3)}`,
    );
  }
  if (options.runtimeImpactMs > maxRuntime) {
    reasons.push(
      `runtime impact ${options.runtimeImpactMs}ms exceeds ${maxRuntime}ms; include in the approval decision`,
    );
  }
  const acceptable = !matchesExistingRule && falsePositiveRate <= maxRate;
  if (acceptable) reasons.push("acceptable for a warning-stage rollout");
  return {
    falsePositiveRate,
    matchesExistingRule,
    runtimeImpactMs: options.runtimeImpactMs,
    acceptable,
    reasons,
  };
}

export function attachEvaluation(
  candidate: RuleCandidate,
  evaluation: RuleEvaluation,
): RuleCandidate {
  return { ...candidate, evaluation };
}

export interface PromotionInput {
  evaluation: RuleEvaluation | undefined;
  /** A human reviewed the warning-stage results. */
  humanApproved: boolean;
  impactAcceptable: boolean;
}

export type PromotionResult =
  | { ok: true; stage: "error"; reason: string }
  | {
      ok: false;
      code: "not-evaluated" | "not-acceptable" | "no-human-approval" | "impact-not-acceptable";
      reason: string;
    };

/**
 * New rules start at warning and may only become errors after evaluation and
 * human review (QLR-004).
 */
export function promoteToError(input: PromotionInput): PromotionResult {
  if (!input.evaluation) return { ok: false, code: "not-evaluated", reason: "evaluate first" };
  if (!input.evaluation.acceptable) {
    return { ok: false, code: "not-acceptable", reason: input.evaluation.reasons.join("; ") };
  }
  if (!input.humanApproved) {
    return { ok: false, code: "no-human-approval", reason: "human review required" };
  }
  if (!input.impactAcceptable) {
    return {
      ok: false,
      code: "impact-not-acceptable",
      reason: `runtime impact ${input.evaluation.runtimeImpactMs}ms is not acceptable`,
    };
  }
  return { ok: true, stage: "error", reason: "warning-stage impact reviewed and accepted" };
}

export interface RollbackPlan {
  ruleId: string;
  steps: string[];
  restoresPolicyVersion: number;
}

/** A rollback procedure accompanies every promoted rule (QLR-004). */
export function rollbackPlan(input: {
  ruleId: string;
  currentPolicyVersion: number;
  restorePolicyVersion: number;
}): RollbackPlan {
  return {
    ruleId: input.ruleId,
    restoresPolicyVersion: input.restorePolicyVersion,
    steps: [
      `open a revert PR restoring quality policy v${input.restorePolicyVersion} (current: v${input.currentPolicyVersion})`,
      `set ${input.ruleId} back to warning or remove it with human approval`,
      "re-run the retrieval and quality evaluation to confirm the regression is gone",
      "keep the candidate record linked to the revert PR for audit",
    ],
  };
}

/**
 * The learner may never weaken a gate (QLR-005): disabling an enabled rule,
 * lowering severity, or relaxing a threshold is refused and only recorded as
 * a knowledge candidate.
 */
export function gateWeakeningReason(
  current: QualityRule,
  change: QualityRuleChange,
): string | undefined {
  if (current.enabled && change.enabled === false) {
    return `disabling ${current.id} is a gate weakening`;
  }
  const severityRank = { info: 0, warning: 1, error: 2 } as const;
  if (
    change.severity !== undefined &&
    severityRank[change.severity] < severityRank[current.severity]
  ) {
    return `lowering ${current.id} severity is a gate weakening`;
  }
  if (
    change.threshold !== undefined &&
    change.threshold !== null &&
    current.threshold !== undefined &&
    change.threshold > current.threshold
  ) {
    return `raising ${current.id} threshold is a gate weakening`;
  }
  return undefined;
}

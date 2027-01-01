import type { ExtractedSignal, SignalKind } from "./extract.js";

export type CandidateKind =
  "lesson" | "skill" | "regression_test_candidate" | "quality_rule_candidate";

export interface ImportanceFactor {
  name: string;
  weight: number;
}

export interface ExtractedCandidate {
  id: string;
  kind: CandidateKind;
  signalKinds: SignalKind[];
  eventIds: string[];
  importance: { score: number; factors: ImportanceFactor[] };
}

const RULES: Record<SignalKind, { kind: CandidateKind; base: number }> = {
  "explicit-correction": { kind: "lesson", base: 0.5 },
  recurrence: { kind: "quality_rule_candidate", base: 0.45 },
  "fail-then-pass": { kind: "regression_test_candidate", base: 0.4 },
  revert: { kind: "lesson", base: 0.55 },
  review: { kind: "lesson", base: 0.3 },
  "design-decision": { kind: "lesson", base: 0.6 },
  "skill-failure": { kind: "skill", base: 0.5 },
};

function candidateId(kind: CandidateKind, eventIds: readonly string[]): string {
  return `lc_${kind}_${[...eventIds].sort().join("_")}`.slice(0, 120);
}

/**
 * Deterministic rule extraction (LEARN-083): rules run before any LLM, and a
 * low-signal episode (for example one format-only diagnostic) yields nothing.
 */
export function extractCandidates(signals: readonly ExtractedSignal[]): ExtractedCandidate[] {
  const byKind = new Map<CandidateKind, { signals: ExtractedSignal[] }>();
  for (const signal of signals) {
    const rule = RULES[signal.kind];
    const entry = byKind.get(rule.kind) ?? { signals: [] };
    entry.signals.push(signal);
    byKind.set(rule.kind, entry);
  }

  const candidates: ExtractedCandidate[] = [];
  for (const [kind, entry] of byKind) {
    const factors: ImportanceFactor[] = entry.signals.map((signal) => ({
      name: `${signal.kind}:${signal.reason}`,
      weight: RULES[signal.kind].base * signal.strength,
    }));
    const distinctEvents = new Set(entry.signals.flatMap((signal) => signal.eventIds));
    factors.push({ name: "distinct-events", weight: Math.min(0.2, distinctEvents.size * 0.02) });
    const score = Math.min(
      1,
      factors.reduce((sum, factor) => sum + factor.weight, 0),
    );
    const eventIds = [...distinctEvents].sort();
    candidates.push({
      id: candidateId(kind, eventIds),
      kind,
      signalKinds: [...new Set(entry.signals.map((signal) => signal.kind))].sort(),
      eventIds,
      importance: { score: Number(score.toFixed(4)), factors },
    });
  }
  return candidates.sort((a, b) =>
    b.importance.score !== a.importance.score
      ? b.importance.score - a.importance.score
      : a.id < b.id
        ? -1
        : 1,
  );
}

export interface CandidateLlmPort {
  propose(input: {
    episodeId: string;
    heuristic: readonly ExtractedCandidate[];
  }): Promise<{ title: string; kind: CandidateKind } | undefined>;
}

export interface LlmBudget {
  maxCalls: number;
  used: number;
  degraded: boolean;
  reasons: string[];
}

export interface LlmCandidateResult {
  candidates: ExtractedCandidate[];
  budget: LlmBudget;
}

/**
 * Optional LLM extension (LEARN-083): heuristics always produce candidates;
 * the LLM only adds when enabled and within budget, and every degradation is
 * recorded.
 */
export async function extractCandidatesWithLlm(
  input: { episodeId: string; signals: readonly ExtractedSignal[] },
  llm: CandidateLlmPort | undefined,
  options: { maxCalls?: number } = {},
): Promise<LlmCandidateResult> {
  const candidates = extractCandidates(input.signals);
  const budget: LlmBudget = {
    maxCalls: options.maxCalls ?? 1,
    used: 0,
    degraded: false,
    reasons: [],
  };
  if (!llm) {
    budget.degraded = true;
    budget.reasons.push("llm-disabled");
    return { candidates, budget };
  }
  if (budget.used >= budget.maxCalls) {
    budget.degraded = true;
    budget.reasons.push("llm-budget-exhausted");
    return { candidates, budget };
  }
  budget.used += 1;
  const proposal = await llm.propose({ episodeId: input.episodeId, heuristic: candidates });
  if (!proposal) {
    budget.degraded = true;
    budget.reasons.push("llm-no-proposal");
    return { candidates, budget };
  }
  candidates.push({
    id: candidateId(proposal.kind, [`llm:${proposal.title}`]),
    kind: proposal.kind,
    signalKinds: [],
    eventIds: [],
    importance: { score: 0.3, factors: [{ name: "llm-proposal", weight: 0.3 }] },
  });
  return { candidates, budget };
}

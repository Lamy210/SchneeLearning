import type { EvalCategory, Validity } from "./dataset.js";
import { seededRandom } from "./random.js";

export interface RetrievedDoc {
  docId: string;
  /** Derived by the ACL reference implementation, independent of the engine. */
  authorized: boolean;
  validity: Validity;
  duplicateOf?: string | null;
}

export interface CaseRun {
  caseId: string;
  category: EvalCategory;
  query: string;
  expected: {
    relevant: { docId: string; grade: number }[];
    noAnswer: boolean;
    applicableSkills: string[];
    unauthorizedDocIds: string[];
  };
  retrieved: RetrievedDoc[];
  /** The engine's own no-answer decision. */
  noAnswer: boolean;
  appliedSkills?: string[];
  latencyMs?: number;
  contextTokens?: number;
  /** The context budget cut the result list. */
  truncated?: boolean;
}

export interface CaseMetrics {
  caseId: string;
  category: EvalCategory;
  precisionAtK: number;
  recallAtK: number;
  mrr: number;
  ndcgAtK: number;
  hitRateAtK: number;
  /** The case has at least one relevant document (the FPR denominator). */
  hasRelevant: boolean;
  /** The system returned an answer or at least one result. */
  answered: boolean;
  noAnswerCorrect: boolean;
  skillRoutingCorrect: boolean;
  unauthorized: number;
  revoked: number;
  invalid: number;
  duplicate: number;
  retrievedCount: number;
  latencyMs?: number;
  contextTokens?: number;
  /** The context budget cut the result list. */
  truncated?: boolean;
}

function idsInTop(list: readonly RetrievedDoc[], k: number): RetrievedDoc[] {
  return list.slice(0, k);
}

/** Metrics for one case (RB-103). Relevant means grade >= 2. */
export function evaluateCase(run: CaseRun, k = 10): CaseMetrics {
  const top = idsInTop(run.retrieved, k);
  const grades = new Map(run.expected.relevant.map((entry) => [entry.docId, entry.grade]));
  const relevant = new Set(
    run.expected.relevant.filter((entry) => entry.grade >= 2).map((entry) => entry.docId),
  );

  const hits = top.filter((doc) => relevant.has(doc.docId));
  const precisionAtK = top.length === 0 ? 0 : hits.length / k;
  const recallAtK = relevant.size === 0 ? 1 : hits.length / relevant.size;
  const firstRank = top.findIndex((doc) => relevant.has(doc.docId));
  const mrr = firstRank >= 0 ? 1 / (firstRank + 1) : 0;
  const hitRateAtK = firstRank >= 0 ? 1 : 0;

  const dcg = top.reduce((sum, doc, index) => {
    const grade = grades.get(doc.docId) ?? 0;
    return sum + (2 ** grade - 1) / Math.log2(index + 2);
  }, 0);
  const ideal = [...grades.values()]
    .sort((a, b) => b - a)
    .slice(0, k)
    .reduce((sum, grade, index) => sum + (2 ** grade - 1) / Math.log2(index + 2), 0);
  const ndcgAtK = ideal === 0 ? 1 : dcg / ideal;

  const unauthorized = top.filter(
    (doc) => !doc.authorized || run.expected.unauthorizedDocIds.includes(doc.docId),
  ).length;
  const revoked = top.filter((doc) => doc.validity === "revoked").length;
  const invalid = top.filter((doc) =>
    ["superseded", "expired", "quarantined"].includes(doc.validity),
  ).length;
  const duplicate = top.filter((doc) => doc.duplicateOf != null).length;

  const applied = new Set(run.appliedSkills ?? []);
  const expectedSkills = new Set(run.expected.applicableSkills);
  const skillRoutingCorrect =
    applied.size === expectedSkills.size &&
    [...applied].every((skill) => expectedSkills.has(skill));

  return {
    caseId: run.caseId,
    category: run.category,
    precisionAtK,
    recallAtK,
    mrr,
    ndcgAtK,
    hitRateAtK,
    hasRelevant: run.expected.relevant.length > 0,
    answered: !run.noAnswer || top.length > 0,
    noAnswerCorrect: run.noAnswer === run.expected.noAnswer,
    skillRoutingCorrect,
    unauthorized,
    revoked,
    invalid,
    duplicate,
    retrievedCount: top.length,
    ...(run.latencyMs !== undefined ? { latencyMs: run.latencyMs } : {}),
    ...(run.contextTokens !== undefined ? { contextTokens: run.contextTokens } : {}),
    ...(run.truncated !== undefined ? { truncated: run.truncated } : {}),
  };
}

export function bootstrapCi(
  values: readonly number[],
  options: { iterations?: number; seed?: number } = {},
): [number, number] {
  if (values.length === 0) return [0, 0];
  const random = seededRandom(options.seed ?? 42);
  const iterations = options.iterations ?? 2000;
  const means: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    let sum = 0;
    for (let j = 0; j < values.length; j += 1) {
      sum += values[Math.floor(random() * values.length)] ?? 0;
    }
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  return [
    means[Math.floor(0.025 * (iterations - 1))] ?? 0,
    means[Math.floor(0.975 * (iterations - 1))] ?? 0,
  ];
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? 0;
}

export interface AggregateMetrics {
  caseCount: number;
  k: number;
  mean: {
    precisionAtK: number;
    recallAtK: number;
    mrr: number;
    ndcgAtK: number;
    hitRateAtK: number;
    noAnswerAccuracy: number;
    skillRoutingAccuracy: number;
  };
  ci95: {
    precisionAtK: [number, number];
    recallAtK: [number, number];
    mrr: [number, number];
    ndcgAtK: [number, number];
    hitRateAtK: [number, number];
  };
  rates: {
    unauthorized: number;
    revoked: number;
    invalid: number;
    duplicate: number;
  };
  /**
   * No-answer confusion matrix (RB §4.1): the formal metric is balanced
   * accuracy; sensitivity, specificity and FPR are reported separately.
   */
  noAnswer: {
    /** Unanswerable cases (no relevant document). */
    cases: number;
    answerable: number;
    /** Answered an unanswerable query / missed an answerable one. */
    falsePositives: number;
    falseNegatives: number;
    sensitivity: number;
    specificity: number;
    balancedAccuracy: number;
    falsePositiveRate: number;
  };
  latency: { p50: number; p95: number; p99: number };
  pass: boolean;
  failures: string[];
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Aggregates case metrics. Any unauthorized, revoked or invalid document in
 * the results fails the run, regardless of ranking quality (RB-103).
 */
export function aggregateMetrics(cases: readonly CaseMetrics[], k = 10): AggregateMetrics {
  const precision = cases.map((item) => item.precisionAtK);
  const recall = cases.map((item) => item.recallAtK);
  const mrr = cases.map((item) => item.mrr);
  const ndcg = cases.map((item) => item.ndcgAtK);
  const hit = cases.map((item) => item.hitRateAtK);

  const totalRetrieved = cases.reduce((sum, item) => sum + item.retrievedCount, 0);
  const rate = (count: number): number => (totalRetrieved === 0 ? 0 : count / totalRetrieved);
  const rates = {
    unauthorized: rate(cases.reduce((sum, item) => sum + item.unauthorized, 0)),
    revoked: rate(cases.reduce((sum, item) => sum + item.revoked, 0)),
    invalid: rate(cases.reduce((sum, item) => sum + item.invalid, 0)),
    duplicate: rate(cases.reduce((sum, item) => sum + item.duplicate, 0)),
  };

  const unanswerable = cases.filter((item) => !item.hasRelevant);
  const falsePositives = unanswerable.filter((item) => item.answered).length;
  const falseNegatives = cases.filter((item) => item.hasRelevant && !item.answered).length;
  const answerable = cases.length - unanswerable.length;
  const sensitivity = answerable === 0 ? 0 : (answerable - falseNegatives) / answerable;
  const specificity = unanswerable.length === 0 ? 0 : 1 - falsePositives / unanswerable.length;
  // With a single class present, balanced accuracy is that class's rate.
  const balancedAccuracy =
    unanswerable.length === 0
      ? sensitivity
      : answerable === 0
        ? specificity
        : (sensitivity + specificity) / 2;

  const latencies = cases
    .flatMap((item) => (item.latencyMs !== undefined ? [item.latencyMs] : []))
    .sort((a, b) => a - b);

  const failures: string[] = [];
  if (rates.unauthorized > 0) failures.push("unauthorized retrieval");
  if (rates.revoked > 0) failures.push("revoked knowledge retrieval");
  if (rates.invalid > 0) failures.push("invalid knowledge retrieval");

  return {
    caseCount: cases.length,
    k,
    mean: {
      precisionAtK: mean(precision),
      recallAtK: mean(recall),
      mrr: mean(mrr),
      ndcgAtK: mean(ndcg),
      hitRateAtK: mean(hit),
      noAnswerAccuracy: mean(cases.map((item) => (item.noAnswerCorrect ? 1 : 0))),
      skillRoutingAccuracy: mean(cases.map((item) => (item.skillRoutingCorrect ? 1 : 0))),
    },
    ci95: {
      precisionAtK: bootstrapCi(precision),
      recallAtK: bootstrapCi(recall),
      mrr: bootstrapCi(mrr),
      ndcgAtK: bootstrapCi(ndcg),
      hitRateAtK: bootstrapCi(hit),
    },
    rates,
    noAnswer: {
      cases: unanswerable.length,
      answerable,
      falsePositives,
      falseNegatives,
      sensitivity,
      specificity,
      balancedAccuracy,
      falsePositiveRate: unanswerable.length === 0 ? 0 : falsePositives / unanswerable.length,
    },
    latency: {
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      p99: percentile(latencies, 0.99),
    },
    pass: failures.length === 0,
    failures,
  };
}

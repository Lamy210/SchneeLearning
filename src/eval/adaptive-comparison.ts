import { migrate, openDatabase } from "../memory/local/db.js";
import {
  type ActivationDecision,
  type AdaptiveBounds,
  type AdaptiveConfig,
  evaluateAdaptiveActivation,
} from "../retrieval/adaptive.js";
import { DEFAULT_ARM_WEIGHTS, SearchEngine } from "../retrieval/engine.js";
import type { CorpusDocument, EvalCase } from "./dataset.js";
import { type AggregateMetrics, aggregateMetrics, type CaseMetrics } from "./metrics.js";
import { runRecallBench } from "./runner.js";

export interface AdaptiveArmSummary {
  aggregate: AggregateMetrics;
  /** Counts, not rates: the gate rejects any violation. */
  security: { unauthorized: number; revoked: number; invalid: number };
}

export interface AdaptiveComparison {
  fixed: AdaptiveArmSummary;
  adaptive: AdaptiveArmSummary;
  delta: { hitRateAtK: number; recallAtK: number; mrr: number; ndcgAtK: number };
  /** ADAPT-003 gate decision for activating the compared configuration. */
  decision: ActivationDecision;
}

function summarize(metrics: readonly CaseMetrics[], k: number): AdaptiveArmSummary {
  const sum = (pick: (metric: CaseMetrics) => number): number =>
    metrics.reduce((total, metric) => total + pick(metric), 0);
  return {
    aggregate: aggregateMetrics(metrics, k),
    security: {
      unauthorized: sum((metric) => metric.unauthorized),
      revoked: sum((metric) => metric.revoked),
      invalid: sum((metric) => metric.invalid),
    },
  };
}

/**
 * Runs the same RecallBench suite twice in isolated in-memory indexes: once
 * with the fixed weights and once with the adaptive plan (ADAPT-003). The
 * gate decision compares hit rate and requires zero permission violations and
 * zero revoked leakage.
 */
export function compareAdaptiveConfigs(options: {
  cases: readonly EvalCase[];
  corpus: readonly CorpusDocument[];
  config: AdaptiveConfig;
  weights?: Readonly<Record<string, number>>;
  bounds?: AdaptiveBounds;
  k?: number;
  now?: () => number;
}): AdaptiveComparison {
  const k = options.k ?? 10;
  const weights = options.weights ?? DEFAULT_ARM_WEIGHTS;
  const arm = (adaptive: boolean): AdaptiveArmSummary => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const engine = new SearchEngine(
        db,
        weights,
        60,
        adaptive
          ? { config: options.config, ...(options.bounds ? { bounds: options.bounds } : {}) }
          : undefined,
      );
      const result = runRecallBench({
        engine,
        cases: options.cases,
        corpus: options.corpus,
        k,
        ...(options.now ? { now: options.now } : {}),
      });
      return summarize(result.metrics, k);
    } finally {
      db.close();
    }
  };

  const fixed = arm(false);
  const adaptive = arm(true);
  const decision = evaluateAdaptiveActivation({
    fixed: {
      hitRate: fixed.aggregate.mean.hitRateAtK,
      permissionViolations: fixed.security.unauthorized,
      revokedLeakage: fixed.security.revoked,
    },
    adaptive: {
      hitRate: adaptive.aggregate.mean.hitRateAtK,
      permissionViolations: adaptive.security.unauthorized,
      revokedLeakage: adaptive.security.revoked,
    },
  });
  return {
    fixed,
    adaptive,
    delta: {
      hitRateAtK: adaptive.aggregate.mean.hitRateAtK - fixed.aggregate.mean.hitRateAtK,
      recallAtK: adaptive.aggregate.mean.recallAtK - fixed.aggregate.mean.recallAtK,
      mrr: adaptive.aggregate.mean.mrr - fixed.aggregate.mean.mrr,
      ndcgAtK: adaptive.aggregate.mean.ndcgAtK - fixed.aggregate.mean.ndcgAtK,
    },
    decision,
  };
}

/** Human-readable comparison report (ADAPT-003 evidence). */
export function adaptiveComparisonMarkdown(comparison: AdaptiveComparison): string {
  const metric = (name: string, pick: (summary: AdaptiveArmSummary) => number): string =>
    `| ${name} | ${pick(comparison.fixed).toFixed(4)} | ${pick(comparison.adaptive).toFixed(4)} | ${(pick(comparison.adaptive) - pick(comparison.fixed)).toFixed(4)} |`;
  return [
    "# Adaptive retrieval comparison",
    "",
    `| 指標 | 固定設定 | 適応 | 差分 |`,
    `| --- | --- | --- | --- |`,
    metric("Hit Rate@k", (summary) => summary.aggregate.mean.hitRateAtK),
    metric("Recall@k", (summary) => summary.aggregate.mean.recallAtK),
    metric("MRR", (summary) => summary.aggregate.mean.mrr),
    metric("nDCG@k", (summary) => summary.aggregate.mean.ndcgAtK),
    metric("Precision@k", (summary) => summary.aggregate.mean.precisionAtK),
    `| 権限違反件数 | ${comparison.fixed.security.unauthorized} | ${comparison.adaptive.security.unauthorized} |`,
    `| 失効混入件数 | ${comparison.fixed.security.revoked} | ${comparison.adaptive.security.revoked} |`,
    `| 無効知識件数 | ${comparison.fixed.security.invalid} | ${comparison.adaptive.security.invalid} |`,
    "",
    `gate: ${comparison.decision.activate ? "activate" : `reject (${comparison.decision.code})`} — ${comparison.decision.reason}`,
    "",
    `| レイテンシ | p50 | p95 | p99 |`,
    `| --- | --- | --- | --- |`,
    `| 固定設定 | ${comparison.fixed.aggregate.latency.p50} | ${comparison.fixed.aggregate.latency.p95} | ${comparison.fixed.aggregate.latency.p99} |`,
    `| 適応 | ${comparison.adaptive.aggregate.latency.p50} | ${comparison.adaptive.aggregate.latency.p95} | ${comparison.adaptive.aggregate.latency.p99} |`,
    "",
  ].join("\n");
}

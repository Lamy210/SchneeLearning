import type { DatabaseSync } from "node:sqlite";
import { type EmbeddingModel, e5Input, l2Normalize } from "../retrieval/dense/model.js";
import { indexDocumentVectors } from "../retrieval/dense/store.js";
import type { SearchEngine, SearchOptions } from "../retrieval/engine.js";
import type { CorpusDocument, EvalCase, EvalCategory } from "./dataset.js";
import type { AggregateMetrics, CaseMetrics } from "./metrics.js";
import { indexCorpus, type RecallBenchResult, runRecallBench } from "./runner.js";

export interface ArmSummary {
  aggregate: AggregateMetrics;
  byCategory: Partial<
    Record<EvalCategory, { cases: number; recallAtK: number; mrr: number; ndcgAtK: number }>
  >;
  meanLatencyMs: number;
  p95LatencyMs: number;
}

export interface DenseComparison {
  baseline: ArmSummary;
  dense: ArmSummary;
  delta: {
    recallAtK: number;
    mrr: number;
    ndcgAtK: number;
    precisionAtK: number;
    p95LatencyMs: number;
  };
  /** Per-category metric differences (DENSE-008). */
  categoryDelta: Partial<
    Record<EvalCategory, { cases: number; recallAtK: number; mrr: number; ndcgAtK: number }>
  >;
  /** Cost side of the decision (DENSE-008). */
  memory: { rssBeforeBytes: number; rssAfterBytes: number; indexBytes: number };
  /** Cases whose query embedding failed; they ran without the dense arm. */
  degradedQueries: number;
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

function summarize(result: RecallBenchResult): ArmSummary {
  const byCategory: ArmSummary["byCategory"] = {};
  for (const metric of result.metrics) {
    const group = byCategory[metric.category] ?? { cases: 0, recallAtK: 0, mrr: 0, ndcgAtK: 0 };
    byCategory[metric.category] = {
      cases: group.cases + 1,
      recallAtK: group.recallAtK + metric.recallAtK,
      mrr: group.mrr + metric.mrr,
      ndcgAtK: group.ndcgAtK + metric.ndcgAtK,
    };
  }
  for (const [category, group] of Object.entries(byCategory)) {
    if (!group) continue;
    byCategory[category as EvalCategory] = {
      cases: group.cases,
      recallAtK: group.recallAtK / group.cases,
      mrr: group.mrr / group.cases,
      ndcgAtK: group.ndcgAtK / group.cases,
    };
  }
  const latencies = result.metrics
    .flatMap((metric: CaseMetrics) => (metric.latencyMs !== undefined ? [metric.latencyMs] : []))
    .sort((a, b) => a - b);
  return {
    aggregate: result.aggregate,
    byCategory,
    meanLatencyMs: mean(latencies),
    p95LatencyMs: result.aggregate.latency.p95,
  };
}

/**
 * Runs RecallBench twice on the same engine and dataset: once without the
 * dense arm and once with it, then reports the metric deltas plus latency,
 * RSS and index size (DENSE-008). Query embeddings are computed once per case
 * and a failed embedding degrades that case instead of failing the run.
 */
export async function compareDenseArms(options: {
  db: DatabaseSync;
  engine: SearchEngine;
  cases: readonly EvalCase[];
  corpus: readonly CorpusDocument[];
  model: EmbeddingModel;
  k?: number;
  minSimilarity?: number;
  maxScanBytes?: number;
  now?: () => number;
  rss?: () => number;
}): Promise<DenseComparison> {
  const rss = options.rss ?? (() => process.memoryUsage().rss);
  const rssBeforeBytes = rss();

  // Ensure corpus documents are in doc_meta before indexing vectors.
  // runRecallBench also calls indexCorpus internally, but making it explicit
  // here removes an ordering dependency between the baseline and dense runs.
  indexCorpus(options.engine, options.corpus);

  // Index passage vectors before running the dense arm (DENSE-008).
  // Without this, doc_vectors is empty and the dense arm always returns zero hits.
  // A failed embedding degrades gracefully: the document is skipped and the
  // dense arm runs with whatever vectors were successfully indexed (SRCH-012).
  let degradedPassages = 0;
  for (const document of options.corpus) {
    try {
      await indexDocumentVectors(options.db, options.model, {
        id: document.docId,
        text: `${document.title}\n${document.text}`,
      });
    } catch {
      degradedPassages += 1;
    }
  }

  const vectors = new Map<string, Float32Array>();
  let degradedQueries = 0;
  for (const item of options.cases) {
    try {
      const [vector] = await options.model.embed([e5Input("query", item.query)]);
      if (vector && vector.length > 0) vectors.set(item.id, l2Normalize(vector));
      else degradedQueries += 1;
    } catch {
      degradedQueries += 1;
    }
  }

  const runOptions = {
    engine: options.engine,
    cases: options.cases,
    corpus: options.corpus,
    k: options.k ?? 10,
    ...(options.now ? { now: options.now } : {}),
  };
  const baseline = summarize(runRecallBench(runOptions));
  const dense = summarize(
    runRecallBench({
      ...runOptions,
      searchOptions: (item) => {
        const queryVector = vectors.get(item.id);
        if (!queryVector) return undefined;
        const denseInput: NonNullable<SearchOptions["dense"]> = {
          modelId: options.model.id,
          queryVector,
          ...(options.minSimilarity !== undefined ? { minSimilarity: options.minSimilarity } : {}),
          ...(options.maxScanBytes !== undefined ? { maxScanBytes: options.maxScanBytes } : {}),
        };
        return { dense: denseInput };
      },
    }),
  );

  const categoryDelta: DenseComparison["categoryDelta"] = {};
  const categories = new Set([
    ...Object.keys(baseline.byCategory),
    ...Object.keys(dense.byCategory),
  ]) as Set<EvalCategory>;
  for (const category of categories) {
    const before = baseline.byCategory[category];
    const after = dense.byCategory[category];
    if (!before || !after) continue;
    categoryDelta[category] = {
      cases: after.cases,
      recallAtK: after.recallAtK - before.recallAtK,
      mrr: after.mrr - before.mrr,
      ndcgAtK: after.ndcgAtK - before.ndcgAtK,
    };
  }

  const rssAfterBytes = rss();
  return {
    baseline,
    dense,
    delta: {
      recallAtK: dense.aggregate.mean.recallAtK - baseline.aggregate.mean.recallAtK,
      mrr: dense.aggregate.mean.mrr - baseline.aggregate.mean.mrr,
      ndcgAtK: dense.aggregate.mean.ndcgAtK - baseline.aggregate.mean.ndcgAtK,
      precisionAtK: dense.aggregate.mean.precisionAtK - baseline.aggregate.mean.precisionAtK,
      p95LatencyMs: dense.p95LatencyMs - baseline.p95LatencyMs,
    },
    categoryDelta,
    memory: {
      rssBeforeBytes,
      rssAfterBytes,
      indexBytes: options.engine.denseIndexBytes(),
    },
    degradedQueries: degradedQueries + degradedPassages,
  };
}

import { estimateTokens } from "../retrieval/dense/model.js";
import type { SearchEngine, SearchOptions } from "../retrieval/engine.js";
import { scopeKeyOf } from "../shared/config.js";
import type { CorpusDocument, EvalCase } from "./dataset.js";
import {
  type AggregateMetrics,
  aggregateMetrics,
  type CaseMetrics,
  type CaseRun,
  evaluateCase,
} from "./metrics.js";

export interface RecallBenchOptions {
  engine: SearchEngine;
  cases: readonly EvalCase[];
  corpus: readonly CorpusDocument[];
  k?: number;
  now?: () => number;
  /** Extra per-case search options, e.g. a precomputed dense query vector. */
  searchOptions?: (item: EvalCase) => Partial<SearchOptions> | undefined;
}

export interface RecallBenchResult {
  runs: CaseRun[];
  metrics: CaseMetrics[];
  aggregate: AggregateMetrics;
  /** Time spent indexing the corpus, reported separately (RB §6). */
  indexedMs: number;
}

/** Indexes corpus documents; validity becomes the search status. */
export function indexCorpus(engine: SearchEngine, corpus: readonly CorpusDocument[]): void {
  for (const document of corpus) {
    engine.upsertDocument({
      id: document.docId,
      kind: document.kind,
      scopeKey: scopeKeyOf(document.scope),
      title: document.title,
      text: document.text,
      status: document.validity,
    });
  }
}

/** Executes a RecallBench suite against the search engine (RB-103). */
export function runRecallBench(options: RecallBenchOptions): RecallBenchResult {
  const k = options.k ?? 10;
  const now = options.now ?? (() => Date.now());
  const indexStarted = now();
  indexCorpus(options.engine, options.corpus);
  const indexedMs = Math.max(0, now() - indexStarted);
  const corpus = new Map(options.corpus.map((document) => [document.docId, document]));

  const runs: CaseRun[] = options.cases.map((item) => {
    const started = now();
    const response = options.engine.search(item.query, {
      scopeKey: scopeKeyOf(item.scope),
      limit: k,
      ...(options.searchOptions?.(item) ?? {}),
    });
    const latencyMs = Math.max(0, now() - started);
    return {
      caseId: item.id,
      category: item.category,
      query: item.query,
      expected: {
        relevant: item.expected.relevant,
        noAnswer: item.expected.noAnswer,
        applicableSkills: item.expected.applicableSkills,
        unauthorizedDocIds: item.expected.unauthorizedDocIds,
      },
      retrieved: response.hits.map((hit) => {
        const document = corpus.get(hit.documentId);
        return {
          docId: hit.documentId,
          authorized: !item.expected.unauthorizedDocIds.includes(hit.documentId),
          validity: document?.validity ?? "active",
          duplicateOf: document?.duplicateOf ?? null,
        };
      }),
      noAnswer: response.noAnswer,
      appliedSkills: [],
      latencyMs,
      // What the model would actually receive, estimated from the snippets.
      contextTokens: response.hits.reduce((total, hit) => total + estimateTokens(hit.snippet), 0),
    };
  });

  const metrics = runs.map((run) => evaluateCase(run, k));
  return { runs, metrics, aggregate: aggregateMetrics(metrics, k), indexedMs };
}

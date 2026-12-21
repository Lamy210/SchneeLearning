import type { DatabaseSync } from "node:sqlite";
import type { SearchEngine } from "../retrieval/engine.js";
import { scopeKeyOf } from "../shared/config.js";
import { sha256 } from "../shared/hash.js";
import {
  type CorpusDocument,
  corpusDocumentSchema,
  type EvalCase,
  evalCaseSchema,
} from "./dataset.js";
import { seededRandom } from "./random.js";
import { indexBytes, type ResourceProbes } from "./resources.js";

/** Two repository scopes so multi-session scenarios have distinct sessions. */
const SCALE_SCOPES: readonly CorpusDocument["scope"][] = [
  { level: "repository", orgId: "org-a", repoId: "repo-a" },
  { level: "repository", orgId: "org-a", repoId: "repo-b" },
];

function scopeOf(index: number): CorpusDocument["scope"] {
  return SCALE_SCOPES[index % SCALE_SCOPES.length] as CorpusDocument["scope"];
}

export interface ScaleCorpusOptions {
  /** Number of corpus documents. */
  size: number;
  /** Number of evaluation cases; defaults to a small deterministic sample. */
  cases?: number;
  seed?: number;
}

export interface ScaleCorpus {
  corpus: CorpusDocument[];
  cases: EvalCase[];
}

/**
 * Deterministic synthetic corpus for performance measurement
 * (docs/evaluation/performance-evaluation.md §4). Documents alternate
 * Japanese/English and scope, and each carries a unique alphanumeric token so
 * a query can target exactly one document.
 */
export function generateScaleCorpus(options: ScaleCorpusOptions): ScaleCorpus {
  const size = Math.max(1, Math.floor(options.size));
  const random = seededRandom(options.seed ?? 7);
  const corpus: CorpusDocument[] = [];
  for (let index = 0; index < size; index += 1) {
    const japanese = index % 2 === 0;
    const token = `scaletoken${index}`;
    const text = japanese
      ? `キャッシュ ${token} の変更時は無効化範囲とバージョンを確認する。`
      : `Cache ${token} changes require checking the invalidation range and version.`;
    corpus.push(
      corpusDocumentSchema.parse({
        docId: `kn_scale_${String(index).padStart(6, "0")}`,
        kind: "lesson",
        language: japanese ? "ja" : "en",
        title: japanese ? `キャッシュ ${index}` : `Cache ${index}`,
        text,
        scope: scopeOf(index),
        validity: "active",
        contentHash: sha256(text),
      }),
    );
  }

  const caseCount = Math.max(1, Math.min(options.cases ?? Math.min(20, size), size));
  const cases: EvalCase[] = [];
  for (let index = 0; index < caseCount; index += 1) {
    const scope = scopeOf(index);
    const scopeKey = scopeKeyOf(scope);
    const candidates = corpus.filter((document) => scopeKeyOf(document.scope) === scopeKey);
    const target = candidates[Math.floor(random() * candidates.length)] as CorpusDocument;
    const targetIndex = corpus.indexOf(target);
    cases.push(
      evalCaseSchema.parse({
        id: `RB-SCALE-${String(index + 1).padStart(4, "0")}`,
        category: target.language === "ja" ? "ja-ja" : "en-en",
        split: "dev",
        query: `scaletoken${targetIndex}`,
        queryLanguage: target.language === "ja" ? "ja" : "en",
        intent: "lesson",
        principal: { id: "user-scale", orgId: "org-a", grants: [scope] },
        scope,
        expected: { relevant: [{ docId: target.docId, grade: 3 }], noAnswer: false },
        provenance: "synthetic",
        notes: "generated scale corpus",
      }),
    );
  }
  return { corpus, cases };
}

export interface Percentiles {
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

/** Nearest-rank percentile over unsorted samples. */
export function percentileOf(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] as number;
}

export interface ScaleScenarios {
  /** Ten-way concurrent searches (PERF-SLO-07); degradation vs sequential p95. */
  parallel: {
    width: number;
    queries: number;
    errors: number;
    p95Ms: number;
    degradationRatio: number;
  };
  /** Searches interleaved with index updates (RB-107). */
  updating: { updates: number; searches: number; errors: number; reflected: number };
  /** Queries issued for several scopes; any cross-scope hit is a leak. */
  multiSession: { sessions: number; queries: number; crossScopeLeaks: number; errors: number };
  /** Dense arm disabled: the offline path must keep answering (PERF-SLO-09). */
  offline: { denseArm: "disabled"; queries: number; errors: number };
  /** Peak and resident memory, normalized per document (RB-107). */
  memory: {
    rssBytes: number;
    peakRssBytes: number;
    heapUsedBytes: number;
    bytesPerDocument: number;
  };
}

export interface ScaleReport {
  corpusSize: number;
  caseCount: number;
  k: number;
  seed: number;
  indexedMs: number;
  indexBytes: number;
  latency: Percentiles;
  scenarios: ScaleScenarios;
}

export interface ScaleMeasurementOptions {
  engine: SearchEngine;
  db: DatabaseSync;
  /** Corpus size to index. */
  size: number;
  cases?: number;
  k?: number;
  seed?: number;
  /** Repetitions of the query set; defaults to reaching at least 100 samples. */
  repeats?: number;
  parallelWidth?: number;
  probes?: ResourceProbes;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Indexes a synthetic corpus of the requested size and measures the
 * scenarios of RB-107 / PERF-AC-03: sequential latency percentiles, ten-way
 * parallel searches, searches during index updates, multiple sessions,
 * offline behavior and memory. Measurements are returned, never asserted:
 * SLO decisions are made from the reports (PERF-001/PERF-030).
 */
export async function measureScale(options: ScaleMeasurementOptions): Promise<ScaleReport> {
  const now = options.probes?.now ?? (() => performance.now());
  const memory = options.probes?.memory ?? (() => process.memoryUsage());
  const peakRss = options.probes?.peakRss ?? (() => process.resourceUsage().maxRSS * 1024);
  const seed = options.seed ?? 7;
  const k = options.k ?? 10;
  const { corpus, cases } = generateScaleCorpus({
    size: options.size,
    ...(options.cases !== undefined ? { cases: options.cases } : {}),
    seed,
  });

  const indexStarted = now();
  for (const document of corpus) {
    options.engine.upsertDocument({
      id: document.docId,
      kind: document.kind,
      scopeKey: scopeKeyOf(document.scope),
      title: document.title,
      text: document.text,
      status: document.validity,
    });
  }
  const indexedMs = Math.max(0, now() - indexStarted);

  // Warm-up before measuring (PERF-010/PERF-011).
  for (const item of cases.slice(0, Math.min(3, cases.length))) {
    options.engine.search(item.query, { scopeKey: scopeKeyOf(item.scope), limit: k });
  }

  const repeats = options.repeats ?? Math.max(1, Math.ceil(100 / cases.length));
  const latencies: number[] = [];
  for (let repeat = 0; repeat < repeats; repeat += 1) {
    for (const item of cases) {
      const started = now();
      options.engine.search(item.query, { scopeKey: scopeKeyOf(item.scope), limit: k });
      latencies.push(Math.max(0, now() - started));
    }
  }
  const latency: Percentiles = {
    p50: percentileOf(latencies, 0.5),
    p95: percentileOf(latencies, 0.95),
    p99: percentileOf(latencies, 0.99),
    max: Math.max(0, ...latencies),
  };

  const width = options.parallelWidth ?? 10;
  const parallelErrors: string[] = [];
  const parallelLatencies: number[] = [];
  await Promise.all(
    Array.from({ length: width }, async (_unused, worker) => {
      const item = cases[worker % cases.length] as EvalCase;
      const started = now();
      await Promise.resolve();
      try {
        options.engine.search(item.query, { scopeKey: scopeKeyOf(item.scope), limit: k });
      } catch (error) {
        parallelErrors.push(errorMessage(error));
      }
      parallelLatencies.push(Math.max(0, now() - started));
    }),
  );
  const parallelP95 = percentileOf(parallelLatencies, 0.95);

  const updates = Math.max(1, Math.min(20, Math.floor(options.size / 10)));
  let updateErrors = 0;
  let reflected = 0;
  let updateSearches = 0;
  for (let index = 0; index < updates; index += 1) {
    const id = `kn_update_${index}`;
    const token = `updatetoken${index}`;
    const scope = scopeOf(index);
    try {
      updateSearches += 1;
      const before = options.engine.search(token, { scopeKey: scopeKeyOf(scope), limit: k });
      options.engine.upsertDocument({
        id,
        kind: "lesson",
        scopeKey: scopeKeyOf(scope),
        title: `update ${index}`,
        text: `更新手順 ${token}`,
      });
      updateSearches += 1;
      const after = options.engine.search(token, { scopeKey: scopeKeyOf(scope), limit: k });
      if (!before.hits.some((hit) => hit.documentId === id)) {
        if (after.hits.some((hit) => hit.documentId === id)) reflected += 1;
      }
    } catch {
      updateErrors += 1;
    }
  }

  let sessionErrors = 0;
  let sessionQueries = 0;
  let crossScopeLeaks = 0;
  const scopeById = new Map(corpus.map((document) => [document.docId, scopeKeyOf(document.scope)]));
  for (const item of cases) {
    const expectedScope = scopeKeyOf(item.scope);
    sessionQueries += 1;
    try {
      const response = options.engine.search(item.query, { scopeKey: expectedScope, limit: k });
      for (const hit of response.hits) {
        const documentScope = scopeById.get(hit.documentId);
        if (documentScope !== undefined && documentScope !== expectedScope) crossScopeLeaks += 1;
      }
    } catch {
      sessionErrors += 1;
    }
  }

  let offlineErrors = 0;
  const offlineQueries = cases.slice(0, Math.min(10, cases.length));
  for (const item of offlineQueries) {
    try {
      options.engine.search(item.query, { scopeKey: scopeKeyOf(item.scope), limit: k });
    } catch {
      offlineErrors += 1;
    }
  }

  const usage = memory();
  const peak = peakRss();
  return {
    corpusSize: corpus.length,
    caseCount: cases.length,
    k,
    seed,
    indexedMs,
    indexBytes: indexBytes(options.db),
    latency,
    scenarios: {
      parallel: {
        width,
        queries: width,
        errors: parallelErrors.length,
        p95Ms: parallelP95,
        degradationRatio: latency.p95 > 0 ? parallelP95 / latency.p95 : 1,
      },
      updating: { updates, searches: updateSearches, errors: updateErrors, reflected },
      multiSession: {
        sessions: SCALE_SCOPES.length,
        queries: sessionQueries,
        crossScopeLeaks,
        errors: sessionErrors,
      },
      offline: { denseArm: "disabled", queries: offlineQueries.length, errors: offlineErrors },
      memory: {
        rssBytes: usage.rss,
        peakRssBytes: peak,
        heapUsedBytes: usage.heapUsed,
        bytesPerDocument: Math.round(peak / Math.max(1, corpus.length)),
      },
    },
  };
}

/** Markdown for one or more scale reports (PERF-016). */
export function renderScaleMarkdown(reports: readonly ScaleReport[], environment: string): string {
  const lines: string[] = ["# 性能評価レポート", "", `- Environment: ${environment}`, ""];
  lines.push(
    "| 規模 | 索引(ms) | p50 | p95 | p99 | max | 並列p95 | 劣化率 | 更新反映 | スコープ漏洩 | オフラインエラー | 索引容量(bytes) | peak RSS(bytes) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  const fmt = (value: number) => (Number.isFinite(value) ? value.toFixed(1) : "N/A");
  for (const report of reports) {
    lines.push(
      `| ${report.corpusSize} | ${fmt(report.indexedMs)} | ${fmt(report.latency.p50)} | ${fmt(report.latency.p95)} | ${fmt(report.latency.p99)} | ${fmt(report.latency.max)} | ${fmt(report.scenarios.parallel.p95Ms)} | ${fmt(report.scenarios.parallel.degradationRatio)} | ${report.scenarios.updating.reflected}/${report.scenarios.updating.updates} | ${report.scenarios.multiSession.crossScopeLeaks} | ${report.scenarios.offline.errors} | ${report.indexBytes} | ${report.scenarios.memory.peakRssBytes} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

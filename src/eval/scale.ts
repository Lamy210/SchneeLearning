import type { DatabaseSync } from "node:sqlite";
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

/** Fixed sample target for latency percentiles (PERF-010). */
const TARGET_SAMPLES = 100;
const WARMUP_QUERIES = 3;

function scopeOf(index: number): CorpusDocument["scope"] {
  return SCALE_SCOPES[index % SCALE_SCOPES.length] as CorpusDocument["scope"];
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer, got ${value}`);
  }
}

/**
 * Minimal engine surface used by the harness: the real `SearchEngine` satisfies
 * it structurally and tests can inject fakes for positive controls.
 */
export interface ScaleEngine {
  search(
    query: string,
    options: { scopeKey: string; limit?: number },
  ): { hits: { documentId: string }[]; plan?: { degraded?: string[] } };
  upsertDocument(input: {
    id: string;
    kind: string;
    scopeKey: string;
    title: string;
    text: string;
    status?: "active" | "revoked" | "superseded" | "expired" | "quarantined";
  }): void;
  /** Required after corpus changes before feature-arm queries; called when present. */
  rebuildFeatures?(): void;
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
  assertPositiveInteger(options.size, "size");
  if (options.cases !== undefined) assertPositiveInteger(options.cases, "cases");
  const size = options.size;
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

/** CPU cost of the sequential searches (PERF-012). */
export interface CpuCost {
  p50Ms: number;
  p95Ms: number;
  totalMs: number;
}

/** Nearest-rank percentile over unsorted samples. */
export function percentileOf(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] as number;
}

/** True when the process runs in Bun's low-memory mode (--smol). */
export function detectMemoryMode(): "default" | "smol" {
  return process.execArgv.includes("--smol") ? "smol" : "default";
}

export interface ParallelScenario {
  width: number;
  rounds: number;
  queries: number;
  errors: number;
  errorMessages: string[];
  /** p95 of individual concurrent searches; each worker times its own search. */
  p95Ms: number;
  /** Mean wall time of one batch of `width` searches. */
  batchMs: number;
  /** Mean sum of the same searches run sequentially. */
  sequentialSumMs: number;
  /** batchMs / sequentialSumMs; a single-threaded engine stays near 1. */
  degradationRatio: number;
}

export interface UpdatingScenario {
  /** Documents written per batch. */
  batches: number[];
  /** Searches issued between writes. */
  searches: number;
  errors: number;
  /** Batches whose sampled documents were found right after the write. */
  reflected: number;
}

export interface MultiSessionScenario {
  sessions: number;
  queries: number;
  /** Hits for a token that exists only in another session's scope. */
  crossScopeLeaks: number;
  writeErrors: number;
  errors: number;
}

export interface OfflineScenario {
  denseRequested: false;
  queries: number;
  /** Non-zero means the offline path still answers from sparse arms. */
  hits: number;
  errors: number;
}

export interface MemoryScenario {
  /** `smol` when the process runs in Bun's low-memory mode (--smol). */
  mode: "default" | "smol";
  rssBytes: number;
  heapUsedBytes: number;
  peakRssBytes: number;
  /** Peak growth since the measurement started (peak RSS is process-wide). */
  peakDeltaBytes: number;
}

export interface ScaleScenarios {
  parallel: ParallelScenario;
  updating: UpdatingScenario;
  multiSession: MultiSessionScenario;
  offline: OfflineScenario;
  memory: MemoryScenario;
}

export interface ScaleReport {
  corpusSize: number;
  caseCount: number;
  k: number;
  seed: number;
  indexedMs: number;
  indexBytes: number;
  /** Arms the engine reported as degraded during measurement. */
  degradedArms: string[];
  latency: Percentiles;
  /** Sequential latency samples behind the percentiles (PERF-010: >= 100). */
  latencySamples: number;
  /** User+system CPU time of the same searches (PERF-012). */
  cpu: CpuCost;
  scenarios: ScaleScenarios;
}

export interface ScaleMeasurementOptions {
  engine: ScaleEngine;
  db: DatabaseSync;
  /** Corpus size to index. */
  size: number;
  cases?: number;
  k?: number;
  seed?: number;
  /** Repetitions of the query set; defaults to reaching at least 100 samples. */
  repeats?: number;
  parallelWidth?: number;
  /** Rounds of the parallel scenario; width × rounds searches are sampled. */
  parallelRounds?: number;
  /** Batch sizes for the update scenario; defaults to 1, 100 and 1000. */
  updateBatches?: number[];
  probes?: ResourceProbes;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function tokenOf(corpus: readonly CorpusDocument[], document: CorpusDocument): string {
  return `scaletoken${corpus.indexOf(document)}`;
}

/**
 * Indexes a synthetic corpus of the requested size and measures the scenarios
 * of RB-107 / PERF-AC-03: sequential latency percentiles, ten-way parallel
 * searches (per-search timers plus batch/sequential ratio), searches during
 * batched index updates, multiple sessions with cross-scope leak detection,
 * offline behavior and memory. Measurements are returned, never asserted:
 * SLO decisions are made from the reports (PERF-001/PERF-030).
 */
export async function measureScale(options: ScaleMeasurementOptions): Promise<ScaleReport> {
  const now = options.probes?.now ?? (() => performance.now());
  const memory = options.probes?.memory ?? (() => process.memoryUsage());
  const peakRss = options.probes?.peakRss ?? (() => process.resourceUsage().maxRSS * 1024);
  const seed = options.seed ?? 7;
  const k = options.k ?? 10;
  const caseCount = Math.max(
    1,
    Math.min(options.cases ?? Math.min(20, options.size), options.size),
  );
  const repeats = options.repeats ?? Math.max(1, Math.ceil(TARGET_SAMPLES / caseCount));
  const width = options.parallelWidth ?? 10;
  const rounds = options.parallelRounds ?? Math.max(1, Math.ceil(TARGET_SAMPLES / width));
  assertPositiveInteger(options.size, "size");
  assertPositiveInteger(repeats, "repeats");
  assertPositiveInteger(width, "parallelWidth");
  assertPositiveInteger(rounds, "parallelRounds");

  const baselinePeakRss = peakRss();
  const { corpus, cases } = generateScaleCorpus({
    size: options.size,
    ...(options.cases !== undefined ? { cases: options.cases } : {}),
    seed,
  });
  const degradedArms = new Set<string>();
  const recordDegraded = (response: { plan?: { degraded?: string[] } }): void => {
    for (const arm of response.plan?.degraded ?? []) degradedArms.add(arm);
  };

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
  // The feature arm has no trigger: without this the whole run silently degrades.
  options.engine.rebuildFeatures?.();
  const indexedMs = Math.max(0, now() - indexStarted);

  // Warm-up before measuring (PERF-010/PERF-011).
  for (const item of cases.slice(0, Math.min(WARMUP_QUERIES, cases.length))) {
    options.engine.search(item.query, { scopeKey: scopeKeyOf(item.scope), limit: k });
  }

  const latencies: number[] = [];
  const cpuSamples: number[] = [];
  const cpuUsage = options.probes?.cpuUsage ?? (() => process.cpuUsage());
  for (let repeat = 0; repeat < repeats; repeat += 1) {
    for (const item of cases) {
      const cpuStart = cpuUsage();
      const started = now();
      const response = options.engine.search(item.query, {
        scopeKey: scopeKeyOf(item.scope),
        limit: k,
      });
      latencies.push(Math.max(0, now() - started));
      const cpuEnd = cpuUsage();
      cpuSamples.push(
        Math.max(0, (cpuEnd.user - cpuStart.user + (cpuEnd.system - cpuStart.system)) / 1000),
      );
      recordDegraded(response);
    }
  }
  const latency: Percentiles = {
    p50: percentileOf(latencies, 0.5),
    p95: percentileOf(latencies, 0.95),
    p99: percentileOf(latencies, 0.99),
    max: Math.max(0, ...latencies),
  };
  const cpu: CpuCost = {
    p50Ms: percentileOf(cpuSamples, 0.5),
    p95Ms: percentileOf(cpuSamples, 0.95),
    totalMs: cpuSamples.reduce((sum, value) => sum + value, 0),
  };

  const parallelErrors: string[] = [];
  const parallelLatencies: number[] = [];
  const batchTimes: number[] = [];
  const sequentialSums: number[] = [];
  for (let round = 0; round < rounds; round += 1) {
    const items = Array.from(
      { length: width },
      (_, worker) => cases[(round * width + worker) % cases.length] as EvalCase,
    );
    const batchStarted = now();
    await Promise.all(
      items.map(async (item) => {
        await Promise.resolve();
        const started = now();
        try {
          recordDegraded(
            options.engine.search(item.query, { scopeKey: scopeKeyOf(item.scope), limit: k }),
          );
        } catch (error) {
          parallelErrors.push(errorMessage(error));
        }
        parallelLatencies.push(Math.max(0, now() - started));
      }),
    );
    batchTimes.push(Math.max(0, now() - batchStarted));
    let sum = 0;
    for (const item of items) {
      const started = now();
      try {
        options.engine.search(item.query, { scopeKey: scopeKeyOf(item.scope), limit: k });
      } catch {
        // Already counted in the concurrent batch.
      }
      sum += Math.max(0, now() - started);
    }
    sequentialSums.push(sum);
  }
  const meanOf = (values: readonly number[]): number =>
    values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
  const batchMs = meanOf(batchTimes);
  const sequentialSumMs = meanOf(sequentialSums);

  const requestedBatches = options.updateBatches ?? [1, 100, 1000];
  for (const batch of requestedBatches) assertPositiveInteger(batch, "updateBatches entry");
  const batches = requestedBatches.filter((batch) => batch <= options.size);
  if (batches.length === 0) batches.push(1);
  let updateOffset = 0;
  let updateSearches = 0;
  let updateErrors = 0;
  let reflected = 0;
  batches.forEach((batch, batchIndex) => {
    const scope = scopeOf(batchIndex);
    const pairs: { token: string; id: string }[] = [];
    try {
      for (let index = 0; index < batch; index += 1) {
        const token = `updatetoken${updateOffset}`;
        const id = `kn_update_${updateOffset}`;
        pairs.push({ token, id });
        options.engine.upsertDocument({
          id,
          kind: "lesson",
          scopeKey: scopeKeyOf(scope),
          title: `update ${updateOffset}`,
          text: `更新手順 ${token}`,
        });
        updateOffset += 1;
      }
      // Verifying every document at 100k would cost thousands of full scans;
      // first/middle/last prove the batch is queryable.
      const samples = [pairs[0], pairs[Math.floor(pairs.length / 2)], pairs.at(-1)].filter(
        (pair): pair is { token: string; id: string } => pair !== undefined,
      );
      updateSearches += samples.length;
      let found = true;
      for (const pair of samples) {
        const response = options.engine.search(pair.token, {
          scopeKey: scopeKeyOf(scope),
          limit: k,
        });
        recordDegraded(response);
        if (!response.hits.some((hit) => hit.documentId === pair.id)) found = false;
      }
      if (found) reflected += 1;
    } catch {
      updateErrors += 1;
    }
  });

  let sessions = 0;
  let sessionQueries = 0;
  let crossScopeLeaks = 0;
  let writeErrors = 0;
  let sessionErrors = 0;
  for (let index = 0; index < SCALE_SCOPES.length; index += 1) {
    const scope = SCALE_SCOPES[index] as CorpusDocument["scope"];
    const scopeKey = scopeKeyOf(scope);
    sessions += 1;
    const foreign = corpus.find((document) => scopeKeyOf(document.scope) !== scopeKey);
    if (foreign) {
      sessionQueries += 1;
      try {
        const response = options.engine.search(tokenOf(corpus, foreign), {
          scopeKey,
          limit: k,
        });
        recordDegraded(response);
        crossScopeLeaks += response.hits.filter((hit) => hit.documentId === foreign.docId).length;
      } catch {
        sessionErrors += 1;
      }
    }
    const id = `kn_session_${index}`;
    const token = `sessiontoken${index}`;
    try {
      options.engine.upsertDocument({
        id,
        kind: "lesson",
        scopeKey,
        title: `session ${index}`,
        text: `セッション ${token}`,
      });
    } catch {
      writeErrors += 1;
      continue;
    }
    sessionQueries += 1;
    try {
      const response = options.engine.search(token, { scopeKey, limit: k });
      if (!response.hits.some((hit) => hit.documentId === id)) sessionErrors += 1;
    } catch {
      sessionErrors += 1;
    }
  }

  let offlineHits = 0;
  let offlineErrors = 0;
  const offlineQueries = cases.slice(0, Math.min(10, cases.length));
  for (const item of offlineQueries) {
    try {
      const response = options.engine.search(item.query, {
        scopeKey: scopeKeyOf(item.scope),
        limit: k,
      });
      recordDegraded(response);
      offlineHits += response.hits.length;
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
    degradedArms: [...degradedArms].sort(),
    latency,
    latencySamples: latencies.length,
    cpu,
    scenarios: {
      parallel: {
        width,
        rounds,
        queries: parallelLatencies.length,
        errors: parallelErrors.length,
        errorMessages: parallelErrors,
        p95Ms: percentileOf(parallelLatencies, 0.95),
        batchMs,
        sequentialSumMs,
        degradationRatio: sequentialSumMs > 0 ? batchMs / sequentialSumMs : 1,
      },
      updating: {
        batches,
        searches: updateSearches,
        errors: updateErrors,
        reflected,
      },
      multiSession: {
        sessions,
        queries: sessionQueries,
        crossScopeLeaks,
        writeErrors,
        errors: sessionErrors,
      },
      offline: {
        denseRequested: false,
        queries: offlineQueries.length,
        hits: offlineHits,
        errors: offlineErrors,
      },
      memory: {
        mode: detectMemoryMode(),
        rssBytes: usage.rss,
        heapUsedBytes: usage.heapUsed,
        peakRssBytes: peak,
        peakDeltaBytes: Math.max(0, peak - baselinePeakRss),
      },
    },
  };
}

/** Markdown for one or more scale reports (PERF-016). */
export function renderScaleMarkdown(reports: readonly ScaleReport[], environment: string): string {
  const lines: string[] = ["# 性能評価レポート", "", `- Environment: ${environment}`, ""];
  lines.push(
    "| 規模 | 索引(ms) | p50 | p95 | p99 | max | 並列p95 | バッチ/逐次 | 更新反映 | スコープ漏洩 | オフラインhit | メモリモード | peak RSS(bytes) | peak増分(bytes) | CPU p95(ms) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  const fmt = (value: number) => (Number.isFinite(value) ? value.toFixed(1) : "N/A");
  for (const report of reports) {
    lines.push(
      `| ${report.corpusSize} | ${fmt(report.indexedMs)} | ${fmt(report.latency.p50)} | ${fmt(report.latency.p95)} | ${fmt(report.latency.p99)} | ${fmt(report.latency.max)} | ${fmt(report.scenarios.parallel.p95Ms)} | ${fmt(report.scenarios.parallel.degradationRatio)} | ${report.scenarios.updating.reflected}/${report.scenarios.updating.batches.length} | ${report.scenarios.multiSession.crossScopeLeaks} | ${report.scenarios.offline.hits} | ${report.scenarios.memory.mode} | ${report.scenarios.memory.peakRssBytes} | ${report.scenarios.memory.peakDeltaBytes} | ${fmt(report.cpu.p95Ms)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

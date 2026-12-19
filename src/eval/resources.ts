import { statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { SearchDocumentInput } from "../retrieval/engine.js";
import type { CaseMetrics } from "./metrics.js";

/** Measured cost of one benchmark step (RB §6). */
export interface ResourceSample {
  wallMs: number;
  cpuMs: number;
  rssBytes: number;
  /** Peak resident set size of the process, from the OS counters. */
  peakRssBytes: number;
  heapUsedBytes: number;
}

/** Injectable probes keep measurements deterministic in tests. */
export interface ResourceProbes {
  now?: () => number;
  cpuUsage?: () => { user: number; system: number };
  memory?: () => { rss: number; heapUsed: number };
  /** Peak RSS in bytes; defaults to the OS maximum resident set. */
  peakRss?: () => number;
}

function probesOf(probes: ResourceProbes) {
  return {
    now: probes.now ?? (() => performance.now()),
    // Microseconds, like process.cpuUsage().
    cpuUsage: probes.cpuUsage ?? (() => process.cpuUsage()),
    memory: probes.memory ?? (() => process.memoryUsage()),
    // ru_maxrss is in kilobytes on POSIX.
    peakRss: probes.peakRss ?? (() => process.resourceUsage().maxRSS * 1024),
  };
}

function sample(
  startedAt: number,
  finishedAt: number,
  cpuStart: { user: number; system: number },
  cpuEnd: { user: number; system: number },
  memory: { rss: number; heapUsed: number },
  peakRssBytes: number,
): ResourceSample {
  return {
    wallMs: Math.max(0, finishedAt - startedAt),
    cpuMs: Math.max(0, (cpuEnd.user - cpuStart.user + (cpuEnd.system - cpuStart.system)) / 1000),
    rssBytes: memory.rss,
    peakRssBytes,
    heapUsedBytes: memory.heapUsed,
  };
}

/** Runs `fn` and records wall time, CPU time and memory around it. */
export function measureResources<T>(
  fn: () => T,
  probes: ResourceProbes = {},
): { value: T; resources: ResourceSample } {
  const { now, cpuUsage, memory, peakRss } = probesOf(probes);
  const startedAt = now();
  const cpuStart = cpuUsage();
  const value = fn();
  const cpuEnd = cpuUsage();
  return {
    value,
    resources: sample(startedAt, now(), cpuStart, cpuEnd, memory(), peakRss()),
  };
}

/** Async form for baselines whose ranking awaits an embedding model. */
export async function measureResourcesAsync<T>(
  fn: () => Promise<T>,
  probes: ResourceProbes = {},
): Promise<{ value: T; resources: ResourceSample }> {
  const { now, cpuUsage, memory, peakRss } = probesOf(probes);
  const startedAt = now();
  const cpuStart = cpuUsage();
  const value = await fn();
  const cpuEnd = cpuUsage();
  return {
    value,
    resources: sample(startedAt, now(), cpuStart, cpuEnd, memory(), peakRss()),
  };
}

/**
 * Bytes occupied by the database and its WAL/SHM side files. In WAL mode the
 * committed pages may live in the log, so the main file's page count alone
 * undercounts.
 */
export function indexBytes(db: DatabaseSync): number {
  const pageCount = db.prepare("PRAGMA page_count").get() as { page_count: number };
  const pageSize = db.prepare("PRAGMA page_size").get() as { page_size: number };
  let bytes = Number(pageCount.page_count) * Number(pageSize.page_size);
  const databases = db.prepare("PRAGMA database_list").all() as { file: string }[];
  for (const { file } of databases) {
    if (!file) continue; // in-memory databases have no side files
    for (const suffix of ["-wal", "-shm"]) {
      try {
        bytes += statSync(`${file}${suffix}`).size;
      } catch {
        // The side file does not exist (yet).
      }
    }
  }
  return bytes;
}

/** Context tokens actually delivered to the model, summed over cases. */
export function contextTokensOf(metrics: readonly CaseMetrics[]): number {
  return metrics.reduce((total, metric) => total + (metric.contextTokens ?? 0), 0);
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? 0;
}

/** Distribution of delivered context, not just the total (RB §4.1). */
export function contextTokenSummary(metrics: readonly CaseMetrics[]): {
  total: number;
  p50: number;
  p95: number;
  truncatedCases: number;
} {
  const values = metrics
    .flatMap((metric) => (metric.contextTokens !== undefined ? [metric.contextTokens] : []))
    .sort((a, b) => a - b);
  return {
    total: values.reduce((sum, value) => sum + value, 0),
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    truncatedCases: metrics.filter((metric) => metric.truncated === true).length,
  };
}

export interface IndexUpdateTiming {
  iterations: number;
  /** Average milliseconds for one add, change and revoke of a document. */
  addMs: number;
  changeMs: number;
  revokeMs: number;
}

/**
 * Averages one add, one change and one revoke over `iterations` runs, which
 * is the "index update time" of RB §4.1 (the bulk build is `indexedMs`).
 */
export function measureIndexUpdates(options: {
  engine: { upsertDocument(input: SearchDocumentInput): void };
  document: SearchDocumentInput;
  iterations?: number;
  now?: () => number;
}): IndexUpdateTiming {
  const now = options.now ?? (() => performance.now());
  const iterations = options.iterations ?? 100;
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new Error(`iterations must be a positive integer, got ${iterations}`);
  }
  const base = options.document;
  const time = (fn: () => void): number => {
    const started = now();
    fn();
    return Math.max(0, now() - started);
  };
  let add = 0;
  let change = 0;
  let revoke = 0;
  for (let index = 0; index < iterations; index += 1) {
    add += time(() => options.engine.upsertDocument({ ...base, id: `${base.id}-add-${index}` }));
    change += time(() => options.engine.upsertDocument({ ...base, text: `${base.text} ${index}` }));
    revoke += time(() => options.engine.upsertDocument({ ...base, status: "revoked" }));
  }
  return {
    iterations,
    addMs: add / iterations,
    changeMs: change / iterations,
    revokeMs: revoke / iterations,
  };
}

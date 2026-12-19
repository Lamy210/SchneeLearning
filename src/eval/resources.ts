import type { DatabaseSync } from "node:sqlite";
import type { CaseMetrics } from "./metrics.js";

/** Measured cost of one benchmark step (RB §6). */
export interface ResourceSample {
  wallMs: number;
  cpuMs: number;
  rssBytes: number;
  heapUsedBytes: number;
}

/** Injectable probes keep measurements deterministic in tests. */
export interface ResourceProbes {
  now?: () => number;
  cpuUsage?: () => { user: number; system: number };
  memory?: () => { rss: number; heapUsed: number };
}

function probesOf(probes: ResourceProbes) {
  return {
    now: probes.now ?? (() => performance.now()),
    // Microseconds, like process.cpuUsage().
    cpuUsage: probes.cpuUsage ?? (() => process.cpuUsage()),
    memory: probes.memory ?? (() => process.memoryUsage()),
  };
}

function sample(
  startedAt: number,
  finishedAt: number,
  cpuStart: { user: number; system: number },
  cpuEnd: { user: number; system: number },
  memory: { rss: number; heapUsed: number },
): ResourceSample {
  return {
    wallMs: Math.max(0, finishedAt - startedAt),
    cpuMs: Math.max(0, (cpuEnd.user - cpuStart.user + (cpuEnd.system - cpuStart.system)) / 1000),
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
  };
}

/** Runs `fn` and records wall time, CPU time and memory around it. */
export function measureResources<T>(
  fn: () => T,
  probes: ResourceProbes = {},
): { value: T; resources: ResourceSample } {
  const { now, cpuUsage, memory } = probesOf(probes);
  const startedAt = now();
  const cpuStart = cpuUsage();
  const value = fn();
  const cpuEnd = cpuUsage();
  return {
    value,
    resources: sample(startedAt, now(), cpuStart, cpuEnd, memory()),
  };
}

/** Async form for baselines whose ranking awaits an embedding model. */
export async function measureResourcesAsync<T>(
  fn: () => Promise<T>,
  probes: ResourceProbes = {},
): Promise<{ value: T; resources: ResourceSample }> {
  const { now, cpuUsage, memory } = probesOf(probes);
  const startedAt = now();
  const cpuStart = cpuUsage();
  const value = await fn();
  const cpuEnd = cpuUsage();
  return {
    value,
    resources: sample(startedAt, now(), cpuStart, cpuEnd, memory()),
  };
}

/** Bytes occupied by the SQLite database (pages × page size). */
export function indexBytes(db: DatabaseSync): number {
  const pageCount = db.prepare("PRAGMA page_count").get() as { page_count: number };
  const pageSize = db.prepare("PRAGMA page_size").get() as { page_size: number };
  return Number(pageCount.page_count) * Number(pageSize.page_size);
}

/** Context tokens actually delivered to the model, summed over cases. */
export function contextTokensOf(metrics: readonly CaseMetrics[]): number {
  return metrics.reduce((total, metric) => total + (metric.contextTokens ?? 0), 0);
}

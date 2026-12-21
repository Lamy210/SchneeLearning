import { describe, expect, it } from "vitest";
import {
  generateScaleCorpus,
  measureScale,
  percentileOf,
  renderScaleMarkdown,
  type ScaleEngine,
} from "../../src/eval/scale.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { scopeKeyOf } from "../../src/shared/config.js";

function deterministicProbes() {
  let tick = 0;
  return {
    now: () => {
      tick += (tick % 3) + 1;
      return tick;
    },
    memory: () => ({ rss: 4096, heapUsed: 2048 }),
    peakRss: () => 8192,
    cpuUsage: () => ({ user: 0, system: 0 }),
  };
}

function fakeEngine(overrides: Partial<ScaleEngine> = {}): ScaleEngine {
  return {
    search: () => ({ hits: [] }),
    upsertDocument: () => {},
    rebuildFeatures: () => {},
    ...overrides,
  };
}

async function withDatabase<T>(
  fn: (db: ReturnType<typeof openDatabase>) => Promise<T>,
): Promise<T> {
  const db = openDatabase(":memory:");
  try {
    migrate(db);
    return await fn(db);
  } finally {
    db.close();
  }
}

describe("performance scale harness (RB-107 / PERF-AC-01..03)", () => {
  it("generates a deterministic corpus with unique documents and per-scope cases", () => {
    const first = generateScaleCorpus({ size: 40, cases: 8, seed: 3 });
    const again = generateScaleCorpus({ size: 40, cases: 8, seed: 3 });
    expect(again).toEqual(first);
    expect(first.corpus).toHaveLength(40);
    expect(new Set(first.corpus.map((document) => document.docId)).size).toBe(40);
    expect(first.cases).toHaveLength(8);
    // Both scopes appear across the cases, so multi-session is exercised.
    expect(new Set(first.cases.map((item) => scopeKeyOf(item.scope)))).toEqual(
      new Set(["org-a__repo-a", "org-a__repo-b"]),
    );
    expect(() => generateScaleCorpus({ size: 0 })).toThrow(/positive integer/);
  });

  it("measures every scenario without errors on a small corpus", async () => {
    await withDatabase(async (db) => {
      const engine = new SearchEngine(db);
      const report = await measureScale({
        engine,
        db,
        size: 120,
        cases: 12,
        repeats: 1,
        parallelWidth: 4,
        parallelRounds: 2,
        probes: deterministicProbes(),
      });
      expect(report.corpusSize).toBe(120);
      expect(report.caseCount).toBe(12);
      expect(report.latencySamples).toBe(12);
      expect(report.indexBytes).toBeGreaterThan(0);
      // The feature arm is rebuilt after indexing, so nothing is degraded.
      expect(report.degradedArms).toEqual([]);
      expect(report.latency.p50).toBeLessThanOrEqual(report.latency.p95);
      expect(report.latency.p95).toBeLessThanOrEqual(report.latency.p99);
      expect(report.scenarios.parallel.queries).toBe(8);
      expect(report.scenarios.parallel.errors).toBe(0);
      expect(report.scenarios.parallel.degradationRatio).toBeGreaterThan(0);
      expect(report.scenarios.updating.batches).toEqual([1, 100]);
      expect(report.scenarios.updating.errors).toBe(0);
      expect(report.scenarios.updating.reflected).toBe(report.scenarios.updating.batches.length);
      expect(report.scenarios.multiSession.sessions).toBe(2);
      expect(report.scenarios.multiSession.errors).toBe(0);
      expect(report.scenarios.multiSession.writeErrors).toBe(0);
      expect(report.scenarios.multiSession.crossScopeLeaks).toBe(0);
      expect(report.scenarios.offline.errors).toBe(0);
      expect(report.scenarios.offline.hits).toBeGreaterThan(0);
      expect(report.scenarios.memory.mode).toBe("default");
      expect(report.scenarios.memory.peakRssBytes).toBe(8192);
      expect(report.cpu.totalMs).toBe(0);

      const markdown = renderScaleMarkdown([report], "test-env");
      expect(markdown).toContain("test-env");
      const tableRows = markdown.split("\n").filter((line) => line.startsWith("|"));
      expect(tableRows.length).toBeGreaterThanOrEqual(3);
      const pipes = new Set(tableRows.map((line) => line.split("|").length));
      expect(pipes.size).toBe(1);
    });
  });

  it("detects a cross-scope leak and a write that does not reflect", async () => {
    await withDatabase(async (db) => {
      // A foreign-scope document returned for every query must be counted as a leak.
      const foreignId = generateScaleCorpus({ size: 20, cases: 4 }).corpus[1]?.docId as string;
      const leaky = await measureScale({
        engine: fakeEngine({
          search: () => ({ hits: [{ documentId: foreignId }], plan: { degraded: ["feature"] } }),
        }),
        db,
        size: 20,
        cases: 4,
        repeats: 1,
        parallelWidth: 2,
        parallelRounds: 1,
        probes: deterministicProbes(),
      });
      expect(leaky.scenarios.multiSession.crossScopeLeaks).toBeGreaterThan(0);
      expect(leaky.degradedArms).toEqual(["feature"]);

      // An engine that never stores anything must not report reflected updates.
      const forgetful = await measureScale({
        engine: fakeEngine(),
        db,
        size: 20,
        cases: 4,
        repeats: 1,
        parallelWidth: 2,
        parallelRounds: 1,
        probes: deterministicProbes(),
      });
      expect(forgetful.scenarios.updating.reflected).toBe(0);
    });
  });

  it("computes nearest-rank percentiles", () => {
    expect(percentileOf([], 0.95)).toBe(0);
    expect(percentileOf([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentileOf([5, 1, 3, 2, 4], 0.95)).toBe(5);
    expect(percentileOf([7], 0.99)).toBe(7);
  });
});

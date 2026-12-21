import { describe, expect, it } from "vitest";
import {
  generateScaleCorpus,
  measureScale,
  percentileOf,
  renderScaleMarkdown,
} from "../../src/eval/scale.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { scopeKeyOf } from "../../src/shared/config.js";

function deterministicProbes() {
  let tick = 0;
  return {
    now: () => ++tick,
    memory: () => ({ rss: 4096, heapUsed: 2048 }),
    peakRss: () => 8192,
    cpuUsage: () => ({ user: 0, system: 0 }),
  };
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
  });

  it("measures every scenario without errors on a small corpus", async () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const engine = new SearchEngine(db);
      const report = await measureScale({
        engine,
        db,
        size: 120,
        cases: 12,
        repeats: 1,
        parallelWidth: 4,
        probes: deterministicProbes(),
      });
      expect(report.corpusSize).toBe(120);
      expect(report.caseCount).toBe(12);
      expect(report.indexBytes).toBeGreaterThan(0);
      expect(report.latency.p50).toBeLessThanOrEqual(report.latency.p95);
      expect(report.latency.p95).toBeLessThanOrEqual(report.latency.p99);
      expect(report.scenarios.parallel.errors).toBe(0);
      expect(report.scenarios.updating.errors).toBe(0);
      expect(report.scenarios.updating.reflected).toBe(report.scenarios.updating.updates);
      expect(report.scenarios.multiSession.errors).toBe(0);
      expect(report.scenarios.multiSession.crossScopeLeaks).toBe(0);
      expect(report.scenarios.offline.errors).toBe(0);
      expect(report.scenarios.memory.peakRssBytes).toBe(8192);

      const markdown = renderScaleMarkdown([report], "test-env");
      expect(markdown).toContain("| 120 |");
      expect(markdown).toContain("test-env");
    } finally {
      db.close();
    }
  });

  it("computes nearest-rank percentiles", () => {
    expect(percentileOf([], 0.95)).toBe(0);
    expect(percentileOf([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentileOf([5, 1, 3, 2, 4], 0.95)).toBe(5);
    expect(percentileOf([7], 0.99)).toBe(7);
  });
});

import { describe, expect, it } from "vitest";
import { evaluateCase } from "../../src/eval/metrics.js";
import {
  contextTokenSummary,
  contextTokensOf,
  indexBytes,
  measureIndexUpdates,
  measureResources,
  measureResourcesAsync,
} from "../../src/eval/resources.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";

describe("resource measurement", () => {
  it("records wall time, CPU time and memory around a call", () => {
    const times = [10, 25];
    const cpus = [
      { user: 100, system: 50 },
      { user: 400, system: 150 },
    ];
    const { value, resources } = measureResources(() => "result", {
      now: () => times.shift() as number,
      cpuUsage: () => cpus.shift() as { user: number; system: number },
      memory: () => ({ rss: 1024, heapUsed: 512 }),
      peakRss: () => 8192,
    });
    expect(value).toBe("result");
    expect(resources).toEqual({
      wallMs: 15,
      cpuMs: expect.closeTo(0.4, 10),
      rssBytes: 1024,
      peakRssBytes: 8192,
      heapUsedBytes: 512,
    });
  });

  it("measures async work too", async () => {
    const times = [0, 5];
    const cpus = [
      { user: 0, system: 0 },
      { user: 2000, system: 0 },
    ];
    const { value, resources } = await measureResourcesAsync(
      async () => {
        await Promise.resolve(1);
        return "done";
      },
      {
        now: () => times.shift() as number,
        cpuUsage: () => cpus.shift() as { user: number; system: number },
        memory: () => ({ rss: 10, heapUsed: 5 }),
        peakRss: () => 50,
      },
    );
    expect(value).toBe("done");
    expect(resources).toMatchObject({ wallMs: 5, cpuMs: 2, peakRssBytes: 50 });
  });

  it("clamps clock skew instead of reporting negative cost", () => {
    const times = [20, 10];
    const cpus = [
      { user: 30, system: 0 },
      { user: 10, system: 0 },
    ];
    const { resources } = measureResources(() => undefined, {
      now: () => times.shift() as number,
      cpuUsage: () => cpus.shift() as { user: number; system: number },
      memory: () => ({ rss: 1, heapUsed: 1 }),
      peakRss: () => 1,
    });
    expect(resources.wallMs).toBe(0);
    expect(resources.cpuMs).toBe(0);
  });

  it("reads the SQLite index size from pages", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const pageSize = (db.prepare("PRAGMA page_size").get() as { page_size: number }).page_size;
      const pageCount = (db.prepare("PRAGMA page_count").get() as { page_count: number })
        .page_count;
      // The schema takes many pages, not just one.
      expect(Number(pageCount)).toBeGreaterThan(1);
      expect(indexBytes(db)).toBe(Number(pageCount) * Number(pageSize));
    } finally {
      db.close();
    }
  });

  it("sums context tokens over cases", () => {
    const base = evaluateCase(
      {
        caseId: "RB-JJ-0001",
        category: "ja-ja",
        query: "q",
        expected: { relevant: [], noAnswer: true, applicableSkills: [], unauthorizedDocIds: [] },
        retrieved: [],
        noAnswer: true,
        appliedSkills: [],
      },
      10,
    );
    expect(contextTokensOf([base])).toBe(0);
    expect(
      contextTokensOf([
        { ...base, contextTokens: 12 },
        { ...base, contextTokens: 30 },
      ]),
    ).toBe(42);

    const summary = contextTokenSummary([
      { ...base, contextTokens: 10 },
      { ...base, contextTokens: 20 },
      { ...base, contextTokens: 30, truncated: true },
      base,
    ]);
    expect(summary).toEqual({ total: 60, p50: 20, p95: 30, truncatedCases: 1 });
    expect(contextTokenSummary([])).toEqual({ total: 0, p50: 0, p95: 0, truncatedCases: 0 });
  });

  it("averages add, change and revoke of one document", () => {
    const calls: string[] = [];
    const engine = {
      upsertDocument(input: { id: string; status?: string }) {
        calls.push(`${input.id}:${input.status ?? "active"}`);
      },
    };
    let clock = 0;
    const timing = measureIndexUpdates({
      engine,
      document: { id: "d1", kind: "lesson", scopeKey: "s", title: "t", text: "x" },
      iterations: 3,
      now: () => {
        clock += 2;
        return clock;
      },
    });
    expect(calls).toHaveLength(9);
    expect(calls.filter((call) => call.endsWith("revoked"))).toHaveLength(3);
    expect(timing).toEqual({ iterations: 3, addMs: 2, changeMs: 2, revokeMs: 2 });
    expect(() =>
      measureIndexUpdates({
        engine,
        document: { id: "d1", kind: "lesson", scopeKey: "s", title: "t", text: "x" },
        iterations: 0,
      }),
    ).toThrow(/positive integer/);
  });
});

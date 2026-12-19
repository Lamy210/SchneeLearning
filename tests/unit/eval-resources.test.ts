import { describe, expect, it } from "vitest";
import { evaluateCase } from "../../src/eval/metrics.js";
import {
  contextTokensOf,
  indexBytes,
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
    });
    expect(value).toBe("result");
    expect(resources).toEqual({
      wallMs: 15,
      cpuMs: expect.closeTo(0.4, 10),
      rssBytes: 1024,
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
      },
    );
    expect(value).toBe("done");
    expect(resources).toMatchObject({ wallMs: 5, cpuMs: 2 });
  });

  it("clamps clock skew instead of reporting negative cost", () => {
    const times = [20, 10];
    const { resources } = measureResources(() => undefined, {
      now: () => times.shift() as number,
      cpuUsage: () => ({ user: 10, system: 0 }),
      memory: () => ({ rss: 1, heapUsed: 1 }),
    });
    expect(resources.wallMs).toBe(0);
  });

  it("reads the SQLite index size from pages", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const pageSize = (db.prepare("PRAGMA page_size").get() as { page_size: number }).page_size;
      expect(indexBytes(db)).toBeGreaterThanOrEqual(Number(pageSize));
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
  });
});

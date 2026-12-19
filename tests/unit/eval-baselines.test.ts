import { describe, expect, it } from "vitest";
import { rankBaseline, runBaselineSuite } from "../../src/eval/baselines.js";
import { P0_MINI_CASES, P0_MINI_CORPUS } from "../../src/eval/p0-mini.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

const DOCUMENTS = [
  { id: "d1", title: "キャッシュキーの設計", text: "キャッシュキーを変更したら無効化する。" },
  { id: "d2", title: "Retry backoff", text: "Exponential backoff with jitter." },
  { id: "d3", title: "SQLite WAL", text: "WAL checkpointing keeps the log bounded." },
];

describe("benchmark baselines", () => {
  it("B0 retrieves nothing", () => {
    expect(rankBaseline("B0", "cache", DOCUMENTS)).toEqual([]);
  });

  it("B1 keeps only documents sharing a query token", () => {
    expect(rankBaseline("B1", "backoff", DOCUMENTS)).toEqual(["d2"]);
    expect(rankBaseline("B1", "zzz", DOCUMENTS)).toEqual([]);
  });

  it("B2 ranks BM25 matches and is deterministic", () => {
    const first = rankBaseline("B2", "wal", DOCUMENTS);
    expect(first[0]).toBe("d3");
    expect(rankBaseline("B2", "wal", DOCUMENTS)).toEqual(first);
  });

  it("B3 matches Japanese partial overlap without word boundaries", () => {
    // No shared token, but shared character trigrams.
    expect(rankBaseline("B3", "キャッシュの無効化", DOCUMENTS)[0]).toBe("d1");
  });

  it("B4 ranks by feature-hashing cosine", () => {
    expect(rankBaseline("B4", "exponential backoff", DOCUMENTS)[0]).toBe("d2");
  });

  it("B9 delegates to the full pipeline and honors k", () => {
    const seen: string[] = [];
    const ranked = rankBaseline("B9", "cache", DOCUMENTS, {
      k: 2,
      schnee: (query) => {
        seen.push(query);
        return ["d3", "d1", "d2"];
      },
    });
    expect(seen).toEqual(["cache"]);
    expect(ranked).toEqual(["d3", "d1"]);
    expect(rankBaseline("B9", "cache", DOCUMENTS)).toEqual([]);
  });
});

describe("baseline suite on P0-mini", () => {
  it("compares every baseline on the same corpus, cases and K", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    try {
      const engine = new SearchEngine(db);
      const results = runBaselineSuite({
        cases: P0_MINI_CASES,
        corpus: P0_MINI_CORPUS,
        k: 10,
        schnee: (query, scopeKey) =>
          engine.search(query, { scopeKey, limit: 10 }).hits.map((hit) => hit.documentId),
      });
      expect(results.map((result) => result.baseline)).toEqual([
        "B0",
        "B1",
        "B2",
        "B3",
        "B4",
        "B9",
      ]);
      const byId = new Map(results.map((result) => [result.baseline, result]));
      // Without retrieval nothing relevant is ever found.
      expect(byId.get("B0")?.aggregate.mean.hitRateAtK).toBe(0);
      // The full pipeline is the only arm that never returns invalid knowledge.
      expect(byId.get("B9")?.aggregate.pass).toBe(true);
      expect(byId.get("B9")?.aggregate.rates.invalid).toBe(0);
      // Lexical baselines know nothing about validity, which the benchmark shows.
      expect(byId.get("B2")?.aggregate.rates.invalid).toBeGreaterThan(0);
      expect(byId.get("B2")?.aggregate.pass).toBe(false);
      // Every baseline is deterministic.
      const again = runBaselineSuite({
        cases: P0_MINI_CASES,
        corpus: P0_MINI_CORPUS,
        k: 10,
        schnee: (query, scopeKey) =>
          engine.search(query, { scopeKey, limit: 10 }).hits.map((hit) => hit.documentId),
      });
      expect(again.map((result) => result.aggregate.mean)).toEqual(
        results.map((result) => result.aggregate.mean),
      );
    } finally {
      db.close();
    }
  });

  it("skips B9 when no full pipeline is provided", () => {
    const results = runBaselineSuite({
      cases: P0_MINI_CASES,
      corpus: P0_MINI_CORPUS,
      baselines: ["B1", "B9"],
    });
    expect(results.map((result) => result.baseline)).toEqual(["B1"]);
  });
});

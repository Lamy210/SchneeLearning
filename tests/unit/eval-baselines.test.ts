import { describe, expect, it } from "vitest";
import { rankBaseline, runBaselineSuite } from "../../src/eval/baselines.js";
import { P0_MINI_CASES, P0_MINI_CORPUS } from "../../src/eval/p0-mini.js";
import { indexCorpus } from "../../src/eval/runner.js";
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

  it("B1 requires every whitespace token (AND)", () => {
    expect(rankBaseline("B1", "backoff", DOCUMENTS)).toEqual(["d2"]);
    // "retry" and "backoff" both match d2; "sqlite" and "backoff" never co-occur.
    expect(rankBaseline("B1", "retry backoff", DOCUMENTS)).toEqual(["d2"]);
    expect(rankBaseline("B1", "sqlite backoff", DOCUMENTS)).toEqual([]);
    expect(rankBaseline("B1", "zzz", DOCUMENTS)).toEqual([]);
    expect(rankBaseline("B1", "  ", DOCUMENTS)).toEqual([]);
  });

  it("B2 ranks BM25 matches and is deterministic", () => {
    const first = rankBaseline("B2", "wal", DOCUMENTS);
    expect(first[0]).toBe("d3");
    expect(rankBaseline("B2", "wal", DOCUMENTS)).toEqual(first);
  });

  it("B3 matches Japanese partial overlap without word boundaries", () => {
    // Character trigrams bridge the paraphrase even without a shared word.
    expect(rankBaseline("B3", "キャッシュを無効化したい", DOCUMENTS)[0]).toBe("d1");
  });

  it("B4 ranks by the engine's feature representation (IDF + L2 cosine)", () => {
    expect(rankBaseline("B4", "exponential backoff", DOCUMENTS)[0]).toBe("d2");
    // Longer documents do not win by length alone.
    const padded = [
      ...DOCUMENTS,
      { id: "d4", title: "noise", text: `${"lorem ipsum ".repeat(200)}` },
    ];
    expect(rankBaseline("B4", "exponential backoff", padded)[0]).toBe("d2");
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

  it("breaks score ties by document id and tolerates k larger than the corpus", () => {
    const twins = [
      { id: "b", title: "same", text: "same text" },
      { id: "a", title: "same", text: "same text" },
    ];
    expect(rankBaseline("B2", "same", twins)).toEqual(["a", "b"]);
    expect(rankBaseline("B1", "same", twins, { k: 99 })).toEqual(["a", "b"]);
    expect(rankBaseline("B1", "same", [], { k: 5 })).toEqual([]);
  });

  it("refuses duplicate document ids instead of silently collapsing them", () => {
    expect(() =>
      rankBaseline("B1", "x", [
        { id: "d", title: "x", text: "x" },
        { id: "d", title: "x", text: "x" },
      ]),
    ).toThrow(/duplicate document id/);
  });
});

describe("baseline suite on P0-mini", () => {
  it("compares every baseline on the same corpus, cases and K", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    try {
      const engine = new SearchEngine(db);
      indexCorpus(engine, P0_MINI_CORPUS);
      const schnee = (query: string, scopeKey: string, k: number) => {
        const response = engine.search(query, { scopeKey, limit: k });
        return { ids: response.hits.map((hit) => hit.documentId), noAnswer: response.noAnswer };
      };
      const results = await runBaselineSuite({
        cases: P0_MINI_CASES,
        corpus: P0_MINI_CORPUS,
        k: 10,
        schnee,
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
      expect(byId.get("B9")?.aggregate.mean.hitRateAtK).toBeGreaterThan(0);
      // Lexical baselines know nothing about validity, which the benchmark shows.
      expect(byId.get("B2")?.aggregate.rates.invalid).toBeGreaterThan(0);
      expect(byId.get("B2")?.aggregate.pass).toBe(false);

      // Scope filtering: knowledge of org-b never appears in org-a's cases.
      const scoped = await runBaselineSuite({
        cases: P0_MINI_CASES.filter((item) => item.category === "stale-conflict-authz"),
        corpus: P0_MINI_CORPUS,
        k: 10,
        baselines: ["B1", "B2"],
      });
      for (const result of scoped) {
        expect(result.aggregate.rates.unauthorized).toBe(0);
      }

      // Every baseline is deterministic.
      const again = await runBaselineSuite({
        cases: P0_MINI_CASES,
        corpus: P0_MINI_CORPUS,
        k: 10,
        schnee,
      });
      expect(again.map((result) => result.aggregate.mean)).toEqual(
        results.map((result) => result.aggregate.mean),
      );
    } finally {
      db.close();
    }
  });

  it("accepts extra baselines (B5-B8) through the same interface", async () => {
    const seen: string[] = [];
    const results = await runBaselineSuite({
      cases: P0_MINI_CASES,
      corpus: P0_MINI_CORPUS,
      baselines: [],
      extraBaselines: [
        {
          id: "B7",
          description: "hybrid RRF",
          rank: (query) => {
            seen.push(query);
            return [];
          },
        },
      ],
      warmup: false,
    });
    expect(results.map((result) => result.baseline)).toEqual(["B7"]);
    expect(results[0]?.description).toBe("hybrid RRF");
    expect(seen).toHaveLength(P0_MINI_CASES.length);
  });

  it("warms up once per case before measuring", async () => {
    let calls = 0;
    await runBaselineSuite({
      cases: P0_MINI_CASES.slice(0, 2),
      corpus: P0_MINI_CORPUS,
      baselines: [],
      extraBaselines: [
        {
          id: "B5",
          description: "repo-lessons",
          rank: () => {
            calls += 1;
            return [];
          },
        },
      ],
    });
    // Two cases, one discarded warmup pass and one measured pass each.
    expect(calls).toBe(4);
  });

  it("rejects a custom baseline that shadows a built-in id", async () => {
    for (const id of ["B2", "b2", " B2 ", ""]) {
      await expect(
        runBaselineSuite({
          cases: [],
          corpus: [],
          extraBaselines: [{ id, description: "x", rank: () => [] }],
        }),
      ).rejects.toThrow(/duplicate baseline id/);
    }
    await expect(
      runBaselineSuite({
        cases: [],
        corpus: [],
        extraBaselines: [
          { id: "B5", description: "x", rank: () => [] },
          { id: "B5", description: "y", rank: () => [] },
        ],
      }),
    ).rejects.toThrow(/duplicate baseline id/);
  });

  it("discards the warmup aggregate and supports async arms with their own no-answer", async () => {
    const calls = new Map<string, number>();
    const results = await runBaselineSuite({
      cases: P0_MINI_CASES.slice(0, 1),
      corpus: P0_MINI_CORPUS,
      baselines: [],
      extraBaselines: [
        {
          id: "B7",
          description: "embedding-like arm",
          // First (warmup) call ranks the relevant document; the measured call
          // must be the one in the aggregate.
          rank: async (query, documents) => {
            const seen = (calls.get(query) ?? 0) + 1;
            calls.set(query, seen);
            // The explicit no-answer decision must be honored even with no
            // ids (the case expects an answer), and the warmup must be gone.
            return seen === 1
              ? { ids: documents.map((document) => document.id), noAnswer: false }
              : { ids: [], noAnswer: false };
          },
        },
      ],
    });
    expect(results[0]?.aggregate.mean.hitRateAtK).toBe(0);
    expect(results[0]?.aggregate.mean.noAnswerAccuracy).toBe(1);
  });

  it("ignores ids a custom arm returns outside the case scope", async () => {
    const results = await runBaselineSuite({
      cases: P0_MINI_CASES.filter((item) => item.category === "stale-conflict-authz"),
      corpus: P0_MINI_CORPUS,
      baselines: [],
      warmup: false,
      extraBaselines: [
        {
          id: "B5",
          description: "global ranker",
          rank: () => ({
            ids: [...P0_MINI_CORPUS.map((document) => document.docId)],
            noAnswer: false,
          }),
        },
      ],
    });
    expect(results[0]?.aggregate.rates.unauthorized).toBe(0);
  });

  it("skips B9 when no full pipeline is provided", async () => {
    const results = await runBaselineSuite({
      cases: P0_MINI_CASES,
      corpus: P0_MINI_CORPUS,
      baselines: ["B1", "B9"],
    });
    expect(results.map((result) => result.baseline)).toEqual(["B1"]);
  });
});

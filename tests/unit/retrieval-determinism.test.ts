import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

const SCOPE = "org-a__repo-a";

const corpus = [
  { id: "d1", title: "キャッシュの無効化", text: "キャッシュを更新したら古いキーを削除する。" },
  { id: "d2", title: "cache invalidation", text: "Delete stale keys after an update." },
  { id: "d3", title: "認証トークン", text: "短命のトークンを使う。 auth token" },
  { id: "d4", title: "エラーコード", text: "ERR_404_XYZ は未検出を表す。" },
];

// Natural language, a substring (trigram) and an identifier (exact).
const QUERIES = ["キャッシュ 無効化 cache", "無効", "ERR_404_XYZ"] as const;

interface Outcome {
  ids: string[];
  scores: number[];
  arms: string[][];
}

function index(engine: SearchEngine, order: readonly number[]): void {
  for (const position of order) {
    const document = corpus[position];
    if (!document) throw new Error("fixture");
    engine.upsertDocument({
      id: document.id,
      kind: "lesson",
      scopeKey: SCOPE,
      title: document.title,
      text: document.text,
    });
  }
}

function searchAll(engine: SearchEngine): Outcome[] {
  return QUERIES.map((query) => {
    const response = engine.search(query, { scopeKey: SCOPE, limit: 5 });
    return {
      ids: response.hits.map((hit) => hit.documentId),
      scores: response.hits.map((hit) => hit.fusedScore),
      arms: response.hits.map((hit) => hit.arms.map((arm) => `${arm.arm}:${arm.rank}`)),
    };
  });
}

function withEngine(run: (engine: SearchEngine, db: DatabaseSync) => Outcome[]): Outcome[] {
  const db = new DatabaseSync(":memory:");
  try {
    migrate(db);
    return run(new SearchEngine(db), db);
  } finally {
    db.close();
  }
}

function fresh(order: readonly number[]): Outcome[] {
  return withEngine((engine) => {
    index(engine, order);
    engine.rebuildFeatures();
    return searchAll(engine);
  });
}

/** The guard without which every comparison below could pass on empty results. */
function expectMeaningful(outcomes: Outcome[]): void {
  const [mixed, substring, exact] = outcomes;
  expect(mixed?.ids.length).toBeGreaterThan(1);
  expect(new Set(mixed?.scores).size).toBe(mixed?.scores.length);
  expect(substring?.ids.length).toBeGreaterThan(0);
  expect(exact?.ids.length).toBeGreaterThan(0);
  const arms = outcomes.flatMap((outcome) => outcome.arms.flat());
  expect(arms.some((arm) => arm.startsWith("trigram:"))).toBe(true);
  expect(arms.some((arm) => arm.startsWith("exact:"))).toBe(true);
}

describe("retrieval determinism (SRCH-013)", () => {
  it("returns the same result twice", () => {
    const base = fresh([0, 1, 2, 3]);
    expectMeaningful(base);
    expect(fresh([0, 1, 2, 3])).toEqual(base);
  });

  it("returns the same result for repeated searches on one engine", () => {
    withEngine((engine) => {
      index(engine, [0, 1, 2, 3]);
      engine.rebuildFeatures();
      expect(searchAll(engine)).toEqual(searchAll(engine));
      return [];
    });
  });

  it("is independent of the indexing order", () => {
    const base = fresh([0, 1, 2, 3]);
    expectMeaningful(base);
    // A rebuild from Git can visit documents in any order.
    expect(fresh([3, 2, 0, 1])).toEqual(base);
    expect(fresh([1, 3, 2, 0])).toEqual(base);
  });

  it("survives a re-index in the same database", () => {
    const base = fresh([0, 1, 2, 3]);
    const rebuilt = withEngine((engine) => {
      index(engine, [0, 1, 2, 3]);
      engine.rebuildFeatures();
      // Re-upsert everything in another order, like a Git sync does.
      index(engine, [2, 0, 3, 1]);
      engine.rebuildFeatures();
      return searchAll(engine);
    });
    expectMeaningful(base);
    expect(rebuilt).toEqual(base);
  });
});

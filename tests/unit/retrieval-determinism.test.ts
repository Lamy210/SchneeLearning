import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

const SCOPE = "org-a__repo-a";

const corpus = [
  {
    id: "d1",
    title: "キャッシュの無効化",
    text: "キャッシュを更新したら古いキーを削除する。",
  },
  { id: "d2", title: "cache invalidation", text: "Delete stale keys after an update." },
  { id: "d3", title: "認証トークン", text: "短命のトークンを使う。 auth token" },
];

interface Outcome {
  ids: string[];
  scores: number[];
  arms: string[][];
}

function run(order: readonly number[]): Outcome {
  const db = new DatabaseSync(":memory:");
  try {
    migrate(db);
    const engine = new SearchEngine(db);
    for (const index of order) {
      const document = corpus[index];
      if (!document) throw new Error("fixture");
      engine.upsertDocument({
        id: document.id,
        kind: "lesson",
        scopeKey: SCOPE,
        title: document.title,
        text: document.text,
      });
    }
    engine.rebuildFeatures();
    const response = engine.search("キャッシュ 無効化 cache", { scopeKey: SCOPE, limit: 5 });
    return {
      ids: response.hits.map((hit) => hit.documentId),
      scores: response.hits.map((hit) => hit.fusedScore),
      arms: response.hits.map((hit) => hit.arms.map((arm) => `${arm.arm}:${arm.rank}`)),
    };
  } finally {
    db.close();
  }
}

describe("retrieval determinism (SRCH-013)", () => {
  it("returns the same result twice", () => {
    expect(run([0, 1, 2])).toEqual(run([0, 1, 2]));
  });

  it("is independent of the indexing order", () => {
    // A rebuild from Git can visit documents in any order.
    expect(run([2, 0, 1])).toEqual(run([0, 1, 2]));
    expect(run([1, 2, 0])).toEqual(run([0, 1, 2]));
  });
});

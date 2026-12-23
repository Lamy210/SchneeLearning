import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/memory/local/db.js";
import { BM25_COLUMN_WEIGHTS, SearchEngine } from "../../src/retrieval/engine.js";

const SCOPE = "org-a__repo-a";

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  return db;
}

// Without column weights the short body match wins; the title weight flips it.
const titleDocument = {
  id: "sk_title",
  kind: "lesson",
  scopeKey: SCOPE,
  title: "needle alpha beta gamma",
  text: "",
};
const bodyDocument = {
  id: "sk_body",
  kind: "lesson",
  scopeKey: SCOPE,
  title: "unrelated",
  text: "needle",
};

function bm25Rank(engine: SearchEngine, id: string): number | undefined {
  const response = engine.search("needle", { scopeKey: SCOPE, limit: 5 });
  return response.hits.find((hit) => hit.documentId === id)?.arms.find((arm) => arm.arm === "bm25")
    ?.rank;
}

describe("BM25 column weights (RET-003)", () => {
  it("boosts a title match over a body match", () => {
    const db = database();
    try {
      expect(BM25_COLUMN_WEIGHTS).toEqual([1, 3, 1, 2]);
      const engine = new SearchEngine(db);
      engine.upsertDocument(titleDocument);
      engine.upsertDocument(bodyDocument);
      expect(bm25Rank(engine, "sk_title")).toBe(1);
      expect(bm25Rank(engine, "sk_body")).toBe(2);
    } finally {
      db.close();
    }
  });

  it("uses the configured column weights", () => {
    const db = database();
    try {
      // Same corpus, no title boost: the order reverses, proving the weights
      // are what decide the ranking.
      const engine = new SearchEngine(db, undefined, 60, undefined, [1, 1, 1, 1]);
      engine.upsertDocument(titleDocument);
      engine.upsertDocument(bodyDocument);
      expect(bm25Rank(engine, "sk_body")).toBe(1);
      expect(bm25Rank(engine, "sk_title")).toBe(2);
      expect(() => new SearchEngine(db, undefined, 60, undefined, [1, 2])).toThrow(
        /per doc_bm25 column/,
      );
    } finally {
      db.close();
    }
  });
});

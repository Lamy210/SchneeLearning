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

describe("BM25 column weights (RET-003)", () => {
  it("ranks a title match above a body match", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      engine.upsertDocument({
        id: "sk_body",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "unrelated",
        text: `needle ${"filler ".repeat(20)}`,
      });
      engine.upsertDocument({
        id: "sk_title",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "needle",
        text: "filler ".repeat(20),
      });
      const response = engine.search("needle", { scopeKey: SCOPE, limit: 5 });
      const bm25Rank = (id: string) =>
        response.hits.find((hit) => hit.documentId === id)?.arms.find((arm) => arm.arm === "bm25")
          ?.rank;
      expect(bm25Rank("sk_title")).toBe(1);
      expect(bm25Rank("sk_body")).toBe(2);
      // One weight per declared column: id (UNINDEXED), title, body, tags.
      expect(BM25_COLUMN_WEIGHTS).toHaveLength(4);
    } finally {
      db.close();
    }
  });
});

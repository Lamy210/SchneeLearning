import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

const SCOPE = "org-a__repo-a";

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  return db;
}

describe("feature arm ranking", () => {
  it("ranks the document sharing the query terms first", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      engine.upsertDocument({
        id: "d1",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "cache",
        text: "cache invalidation range",
      });
      engine.upsertDocument({
        id: "d2",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "other",
        text: "unrelated topic entirely",
      });
      engine.upsertDocument({
        id: "d3",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "third",
        text: "cache version check",
      });
      engine.rebuildFeatures();

      const response = engine.search("cache invalidation", { scopeKey: SCOPE, limit: 5 });
      const rankOf = (documentId: string): number | undefined =>
        response.hits
          .find((hit) => hit.documentId === documentId)
          ?.arms.find((entry) => entry.arm === "feature")?.rank;
      expect(rankOf("d1")).toBe(1);
      // A document sharing only one query term ranks behind it.
      const d3 = rankOf("d3");
      if (d3 !== undefined) expect(d3).toBeGreaterThan(1);
    } finally {
      db.close();
    }
  });
});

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

function counts(db: DatabaseSync): { fts: number; mapped: number } {
  const fts = db.prepare("SELECT COUNT(*) AS n FROM doc_bm25").get() as { n: number };
  const mapped = db.prepare("SELECT COUNT(*) AS n FROM doc_bm25_map").get() as { n: number };
  const trigram = db.prepare("SELECT COUNT(*) AS n FROM doc_trigram_map").get() as { n: number };
  expect(trigram.n).toBe(mapped.n);
  return { fts: fts.n, mapped: mapped.n };
}

describe("FTS rowid mapping", () => {
  it("keeps one mapped FTS row per document across upserts", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      engine.upsertDocument({
        id: "d1",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "cache",
        text: "alpha tokenone",
      });
      engine.upsertDocument({
        id: "d2",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "cache",
        text: "beta tokentwo",
      });
      expect(counts(db)).toEqual({ fts: 2, mapped: 2 });

      // Re-indexing the same id replaces its rows instead of appending.
      engine.upsertDocument({
        id: "d1",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "cache",
        text: "gamma tokenthree",
      });
      expect(counts(db)).toEqual({ fts: 2, mapped: 2 });
      expect(engine.search("tokenone", { scopeKey: SCOPE, limit: 5 }).hits).toHaveLength(0);
      expect(
        engine
          .search("tokenthree", { scopeKey: SCOPE, limit: 5 })
          .hits.map((hit) => hit.documentId),
      ).toEqual(["d1"]);
    } finally {
      db.close();
    }
  });

  it("removes the FTS rows when a document is removed", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      engine.upsertDocument({
        id: "d1",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "cache",
        text: "alpha tokenone",
      });
      engine.upsertDocument({
        id: "d2",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "cache",
        text: "beta tokentwo",
      });
      engine.removeDocument("d1");
      expect(counts(db)).toEqual({ fts: 1, mapped: 1 });
      expect(engine.search("tokenone", { scopeKey: SCOPE, limit: 5 }).hits).toHaveLength(0);
      expect(engine.search("tokentwo", { scopeKey: SCOPE, limit: 5 }).hits).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});

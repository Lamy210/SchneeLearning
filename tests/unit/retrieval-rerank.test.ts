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

function upsert(engine: SearchEngine, id: string, title: string, text: string): void {
  engine.upsertDocument({ id, kind: "lesson", scopeKey: SCOPE, title, text });
}

describe("retrieval reranking and MMR (RET-008)", () => {
  it("reranks without changing the hit set or any fused score", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      upsert(engine, "d1", "needle alpha", "");
      upsert(engine, "d2", "other", "needle");
      const plain = engine.search("needle", { scopeKey: SCOPE, limit: 5 });
      const reranked = engine.search("needle", { scopeKey: SCOPE, limit: 5, rerank: true });
      expect(reranked.hits.map((hit) => hit.documentId).sort()).toEqual(
        plain.hits.map((hit) => hit.documentId).sort(),
      );
      for (const hit of reranked.hits) {
        expect(hit.fusedScore).toBe(
          plain.hits.find((entry) => entry.documentId === hit.documentId)?.fusedScore,
        );
      }
    } finally {
      db.close();
    }
  });

  it("MMR moves a diverse result above a near-duplicate", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      upsert(engine, "d1", "cache invalidation", "");
      upsert(engine, "d2", "cache invalidation", "");
      upsert(engine, "d3", "token budget", "cache invalidation");
      const plain = engine.search("cache invalidation", { scopeKey: SCOPE, limit: 5 });
      expect(plain.hits.map((hit) => hit.documentId)).toEqual(["d1", "d2", "d3"]);
      const diverse = engine.search("cache invalidation", {
        scopeKey: SCOPE,
        limit: 5,
        mmr: true,
      });
      const ids = diverse.hits.map((hit) => hit.documentId);
      expect(ids[0]).toBe("d1");
      expect(ids.indexOf("d3")).toBeLessThan(ids.indexOf("d2"));
    } finally {
      db.close();
    }
  });
});

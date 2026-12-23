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

function ids(
  engine: SearchEngine,
  options: { rerank?: boolean; mmr?: boolean; mmrLambda?: number },
) {
  return engine
    .search("cache invalidation", { scopeKey: SCOPE, limit: 5, ...options })
    .hits.map((hit) => hit.documentId);
}

describe("retrieval reranking and MMR (RET-008)", () => {
  it("does not change the hit set or fused scores when reranking", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      upsert(engine, "d1", "cache invalidation", "");
      upsert(engine, "d2", "other", "cache invalidation");
      const plain = engine.search("cache invalidation", { scopeKey: SCOPE, limit: 5 });
      const reranked = engine.search("cache invalidation", {
        scopeKey: SCOPE,
        limit: 5,
        rerank: true,
      });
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

  it("MMR diversifies at lambda 0 and follows relevance at lambda 1", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      upsert(engine, "d1", "cache invalidation", "");
      upsert(engine, "d2", "cache invalidation", "");
      upsert(engine, "d3", "cache invalidation budget", "");
      expect(ids(engine, {})).toEqual(["d1", "d2", "d3"]);
      // Pure diversity pushes the least similar document above the duplicate.
      expect(ids(engine, { mmr: true, mmrLambda: 0 })).toEqual(["d1", "d3", "d2"]);
      // Pure relevance keeps the fused order.
      expect(ids(engine, { mmr: true, mmrLambda: 1 })).toEqual(["d1", "d2", "d3"]);
    } finally {
      db.close();
    }
  });
});

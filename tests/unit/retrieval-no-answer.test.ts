import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/memory/local/db.js";
import { vectorToBlob } from "../../src/retrieval/dense/store.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

const SCOPE = "org-a__repo-a";

function setup(): { db: DatabaseSync; engine: SearchEngine } {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const engine = new SearchEngine(db);
  engine.upsertDocument({
    id: "d1",
    kind: "lesson",
    scopeKey: SCOPE,
    title: "cache invalidation",
    text: "cache invalidation range",
  });
  return { db, engine };
}

describe("no-answer threshold (SRCH-038)", () => {
  it("rejects a weak substring-only match and returns an empty context", () => {
    const { db, engine } = setup();
    try {
      // "cach" only matches through the trigram arm: the feature arm has no
      // IDF before rebuildFeatures, so it is degraded here. If that changes,
      // this fails loudly instead of silently testing something else.
      const response = engine.search("cach", { scopeKey: SCOPE, limit: 5 });
      expect(response.plan.degraded).toContain("feature");
      expect(response.noAnswer).toBe(true);
      expect(response.hits).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("answers when a supported arm matches", () => {
    const { db, engine } = setup();
    try {
      const response = engine.search("cache inv", { scopeKey: SCOPE, limit: 5 });
      expect(response.noAnswer).toBe(false);
      expect(response.hits.map((hit) => hit.documentId)).toEqual(["d1"]);
    } finally {
      db.close();
    }
  });

  it("does not let an unfloored dense hit suppress a supported answer", () => {
    // The dense hit may still be returned as context (like a weak trigram
    // hit); it only must not decide the no-answer question.
    const { db, engine } = setup();
    try {
      engine.upsertDocument({
        id: "d0",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "unrelated",
        text: "全く関係ない内容",
      });
      db.prepare(
        "INSERT INTO doc_vectors (id, chunk, vector, content_hash, model_id) SELECT ?, 0, ?, content_hash, ? FROM doc_meta WHERE id = ?",
      ).run("d0", vectorToBlob(new Float32Array([1, 0])), "fake", "d0");
      engine.upsertDocument({
        id: "d1",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "手順",
        text: "認証について",
      });
      // d0 wins the RRF tie by id but has no evidence-bearing arm, so the
      // bm25 hit must still answer.
      const response = engine.search("認証 手順", {
        scopeKey: SCOPE,
        limit: 5,
        dense: { modelId: "fake", queryVector: new Float32Array([1, 0]) },
      });
      expect(response.noAnswer).toBe(false);
      const ids = response.hits.map((hit) => hit.documentId);
      expect(ids).toContain("d1");
      // The unfloored dense hit is still ranked (and returned) but carries no evidence.
      expect(ids).toContain("d0");
      expect(
        response.hits.find((hit) => hit.documentId === "d0")?.arms.map((arm) => arm.arm),
      ).toEqual(["dense"]);
    } finally {
      db.close();
    }
  });

  it("treats an unfloored dense hit as weak evidence", () => {
    const { db, engine } = setup();
    try {
      db.prepare(
        "INSERT INTO doc_vectors (id, chunk, vector, content_hash, model_id) SELECT ?, 0, ?, content_hash, ? FROM doc_meta WHERE id = ?",
      ).run("d1", vectorToBlob(new Float32Array([1, 0])), "fake", "d1");
      const dense = { modelId: "fake", queryVector: new Float32Array([1, 0]) };
      expect(engine.search("zzz", { scopeKey: SCOPE, limit: 5, dense }).noAnswer).toBe(true);
      expect(
        engine.search("zzz", { scopeKey: SCOPE, limit: 5, dense: { ...dense, minSimilarity: 0.5 } })
          .noAnswer,
      ).toBe(false);
    } finally {
      db.close();
    }
  });

  it("describes exact matches as an arm", () => {
    const { db, engine } = setup();
    try {
      engine.upsertDocument({
        id: "d1",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "err",
        text: "code ERR_404_XYZ here",
      });
      const response = engine.search("ERR_404_XYZ", { scopeKey: SCOPE, limit: 5 });
      expect(response.noAnswer).toBe(false);
      expect(response.hits[0]?.arms.map((arm) => arm.arm)).toContain("exact");
    } finally {
      db.close();
    }
  });

  it("clears truncated when there is no answer", () => {
    const { db, engine } = setup();
    try {
      const response = engine.search("cach", { scopeKey: SCOPE, limit: 5, budgetTokens: 1 });
      expect(response.noAnswer).toBe(true);
      expect(response.truncated).toBe(false);
    } finally {
      db.close();
    }
  });

  it("rejects an unmatched query", () => {
    const { db, engine } = setup();
    try {
      expect(engine.search("zzz", { scopeKey: SCOPE, limit: 5 })).toEqual(
        expect.objectContaining({ noAnswer: true, hits: [] }),
      );
    } finally {
      db.close();
    }
  });
});

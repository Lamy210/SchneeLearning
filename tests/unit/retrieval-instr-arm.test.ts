import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/memory/local/db.js";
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
    title: "認証トークン",
    text: "認証は短命トークンを使う。",
  });
  engine.upsertDocument({
    id: "d2",
    kind: "lesson",
    scopeKey: SCOPE,
    title: "cache",
    text: "cache keys",
  });
  return { db, engine };
}

describe("short-phrase partial match arm (RET-003)", () => {
  it("scans only when no other arm matched", () => {
    const { db, engine } = setup();
    try {
      // "認" is a substring of the segmented token 認証: bm25 and trigram find nothing.
      const fallback = engine.search("認", { scopeKey: SCOPE, limit: 5 });
      expect(fallback.plan.arms).toContain("instr");
      // Weak evidence alone does not answer (SRCH-038).
      expect(fallback.noAnswer).toBe(true);
      expect(fallback.hits).toEqual([]);

      // A segmented two-character word is matched by bm25, so no scan runs.
      const exactWord = engine.search("認証", { scopeKey: SCOPE, limit: 5 });
      expect(exactWord.plan.arms).toContain("bm25");
      expect(exactWord.plan.arms).not.toContain("instr");
    } finally {
      db.close();
    }
  });

  it("does not scan for three or more characters", () => {
    const { db, engine } = setup();
    try {
      const response = engine.search("cache", { scopeKey: SCOPE, limit: 5 });
      expect(response.plan.arms).toContain("trigram");
      expect(response.plan.arms).not.toContain("instr");
    } finally {
      db.close();
    }
  });

  it("filters instr candidates by scope and status", () => {
    const { db, engine } = setup();
    try {
      engine.upsertDocument({
        id: "d3",
        kind: "lesson",
        scopeKey: "org-b__repo-b",
        title: "認証",
        text: "認証",
      });
      engine.upsertDocument({
        id: "d4",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "認証",
        text: "認証",
        status: "revoked",
      });
      const response = engine.search("認", { scopeKey: SCOPE, limit: 50 });
      // The fallback arm may only see documents that the visibility clause allows,
      // and a weak-only result never returns hits.
      expect(response.plan.arms).toContain("instr");
      expect(response.hits.map((hit) => hit.documentId)).not.toContain("d3");
      expect(response.hits.map((hit) => hit.documentId)).not.toContain("d4");
    } finally {
      db.close();
    }
  });
});

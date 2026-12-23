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

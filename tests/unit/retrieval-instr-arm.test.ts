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
  it("matches two-character queries through the instr arm", () => {
    const { db, engine } = setup();
    try {
      const response = engine.search("認証", { scopeKey: SCOPE, limit: 5 });
      expect(response.plan.arms).toContain("instr");
      expect(response.noAnswer).toBe(false);
      expect(
        response.hits.find((hit) => hit.documentId === "d1")?.arms.map((arm) => arm.arm),
      ).toContain("instr");
    } finally {
      db.close();
    }
  });

  it("scans for one-character queries but keeps them weak evidence", () => {
    const { db, engine } = setup();
    try {
      const response = engine.search("認", { scopeKey: SCOPE, limit: 5 });
      expect(response.plan.arms).toContain("instr");
      // A one-character substring alone does not answer (SRCH-038).
      expect(response.noAnswer).toBe(true);
      expect(response.hits).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("does not scan for three or more characters", () => {
    const { db, engine } = setup();
    try {
      expect(engine.search("cache", { scopeKey: SCOPE, limit: 5 }).plan.arms).not.toContain(
        "instr",
      );
    } finally {
      db.close();
    }
  });
});

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { loadTermDictionary, type TermDictionary } from "../../src/retrieval/terms.js";

const SCOPE = "org-a__repo-a";

const DICTIONARY = loadTermDictionary(`terms:
  - canonical: キャッシュ
    ja: [キャッシュ]
    en: [cache]
    abbreviations: []
    doNotTranslate: false
  - canonical: SQLite
    ja: []
    en: [SQLite]
    abbreviations: [SQLite3]
    doNotTranslate: true
`);

function setup(dictionary?: TermDictionary): { db: DatabaseSync; engine: SearchEngine } {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const engine = new SearchEngine(db, undefined, 60, undefined, undefined, dictionary);
  engine.upsertDocument({
    id: "d1",
    kind: "lesson",
    scopeKey: SCOPE,
    title: "キャッシュの無効化",
    text: "キャッシュを更新したら古いキーを削除する。",
  });
  return { db, engine };
}

describe("dictionary arm (RET-005)", () => {
  it("finds a Japanese document through the English alias", () => {
    const { db, engine } = setup(DICTIONARY);
    try {
      const response = engine.search("cache", { scopeKey: SCOPE, limit: 5 });
      expect(response.plan.arms).toContain("dictionary");
      const hit = response.hits.find((entry) => entry.documentId === "d1");
      expect(hit?.arms.map((arm) => arm.arm)).toContain("dictionary");
      // The original query still runs its own arm.
      expect(response.plan.arms).toContain("bm25");
    } finally {
      db.close();
    }
  });

  it("does not expand doNotTranslate terms", () => {
    const { db, engine } = setup(DICTIONARY);
    try {
      expect(engine.search("SQLite", { scopeKey: SCOPE, limit: 5 }).plan.arms).not.toContain(
        "dictionary",
      );
    } finally {
      db.close();
    }
  });

  it("has no dictionary arm without a dictionary", () => {
    const { db, engine } = setup();
    try {
      expect(engine.search("cache", { scopeKey: SCOPE, limit: 5 }).plan.arms).not.toContain(
        "dictionary",
      );
    } finally {
      db.close();
    }
  });
});

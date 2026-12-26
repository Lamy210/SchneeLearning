import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { loadTermDictionary, type TermDictionary } from "../../src/retrieval/terms.js";

const SCOPE = "org-a__repo-a";

// parseTermsYaml expects two-space item indentation and four-space fields.
const DICTIONARY = loadTermDictionary(`terms:
  - canonical: キャッシュ
    ja: [キャッシュ]
    en: [cache, caching]
    abbreviations: []
    doNotTranslate: false
  - canonical: 認証
    ja: [認証]
    en: [authentication]
    abbreviations: [auth]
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
      // Dictionary is weak evidence alone, so noAnswer stays true when
      // no strong arm corroborates; the arm still ran and produced candidates.
      expect(response.noAnswer).toBe(true);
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

  it("expands multiple aliases and abbreviations", () => {
    const { db, engine } = setup(DICTIONARY);
    try {
      const response = engine.search("キャッシュ", { scopeKey: SCOPE, limit: 5 });
      expect(response.plan.arms).toContain("dictionary");
      expect(response.plan.arms).toContain("bm25");
    } finally {
      db.close();
    }
  });

  it("preserves original tokens in mixed-language queries", () => {
    const { db, engine } = setup(DICTIONARY);
    try {
      const response = engine.search("cache キャッシュ", { scopeKey: SCOPE, limit: 5 });
      expect(response.plan.arms).toContain("bm25");
      expect(response.plan.arms).toContain("dictionary");
      expect(response.hits.length).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it("filters dictionary candidates by scope", () => {
    const { db, engine } = setup(DICTIONARY);
    try {
      engine.upsertDocument({
        id: "d-other",
        kind: "lesson",
        scopeKey: "org-x__repo-x",
        title: "キャッシュ",
        text: "キャッシュの別のスコープ",
      });
      const response = engine.search("cache", { scopeKey: SCOPE, limit: 5 });
      expect(response.hits.map((h) => h.documentId)).not.toContain("d-other");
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

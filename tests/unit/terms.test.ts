import { describe, expect, it } from "vitest";
import { expandQuery, loadTermDictionary, parseTermsYaml } from "../../src/retrieval/terms.js";

const TERMS = `# Technical terms (Git-managed, reviewed)
terms:
  - canonical: キャッシュ
    ja: [キャッシュ]
    en: [cache, caching]
    abbreviations: []
    doNotTranslate: false
  - canonical: SQLite
    ja: []
    en: [SQLite]
    abbreviations: [SQLite3]
    doNotTranslate: true
  - canonical: 認証
    ja: [認証]
    en:
      - auth
      - authentication
    abbreviations: [authn]
    doNotTranslate: false
`;

describe("term dictionary (RET-005)", () => {
  it("parses the documented YAML shape", () => {
    const terms = parseTermsYaml(TERMS);
    expect(terms).toHaveLength(3);
    expect(terms[0]).toEqual({
      canonical: "キャッシュ",
      ja: ["キャッシュ"],
      en: ["cache", "caching"],
      abbreviations: [],
      doNotTranslate: false,
    });
    expect(terms[1]?.doNotTranslate).toBe(true);
    expect(terms[2]?.en).toEqual(["auth", "authentication"]);
  });

  it("rejects malformed files", () => {
    expect(() => parseTermsYaml("glossary:\n  - canonical: x\n")).toThrow(/terms:/);
    expect(() => parseTermsYaml("terms:\n  - canonical: x\n    doNotTranslate: maybe\n")).toThrow(
      /doNotTranslate/,
    );
    expect(() =>
      parseTermsYaml(
        "terms:\n  - canonical: x\n    ja: [x]\n    en: []\n    abbreviations: []\n    doNotTranslate: false\n    extra: 1\n",
      ),
    ).toThrow(/extra/);
    expect(() =>
      parseTermsYaml(
        "terms:\n  - canonical: x\n    canonical: y\n    ja: []\n    en: []\n    abbreviations: []\n    doNotTranslate: false\n",
      ),
    ).toThrow(/duplicate/);
  });

  it("rejects a surface form claimed by two entries", () => {
    const duplicated = `terms:
  - canonical: cache
    ja: []
    en: [cache]
    abbreviations: []
    doNotTranslate: false
  - canonical: キャッシュ
    ja: []
    en: [Cache]
    abbreviations: []
    doNotTranslate: false
`;
    expect(() => loadTermDictionary(duplicated)).toThrow(/listed by both/);
  });

  it("expands JA to EN and back without deleting the original words", () => {
    const dictionary = loadTermDictionary(TERMS);
    const ja = expandQuery("キャッシュ を更新", dictionary);
    expect(ja.original).toEqual(["キャッシュ", "を更新"]);
    expect(ja.expanded).toEqual(["cache", "caching"]);
    expect(ja.matched.map((entry) => entry.canonical)).toEqual(["キャッシュ"]);

    const en = expandQuery("cache invalidation", dictionary);
    expect(en.expanded).toEqual(["caching", "キャッシュ"]);
    expect(en.original).toEqual(["cache", "invalidation"]);
  });

  it("respects doNotTranslate and word boundaries", () => {
    const dictionary = loadTermDictionary(TERMS);
    const sqlite = expandQuery("SQLite の設定", dictionary);
    expect(sqlite.doNotTranslate).toEqual(["SQLite"]);
    // doNotTranslate entries are never expanded (no SQLite3 alternative).
    expect(sqlite.expanded).toEqual([]);

    expect(expandQuery("author of the page", dictionary).matched).toEqual([]);
    expect(expandQuery("auth flow", dictionary).matched.map((entry) => entry.canonical)).toEqual([
      "認証",
    ]);
    expect(expandQuery("nothing here", dictionary).expanded).toEqual([]);
  });
});

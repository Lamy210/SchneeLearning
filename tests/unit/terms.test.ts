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

  it("parses quoted scalars fail-closed", () => {
    const terms = parseTermsYaml(
      "terms: # header comment\r\n  - canonical: 'a #b'\r\n    ja: []\r\n    en: [\"a, b\", c]\r\n    abbreviations: []\r\n    doNotTranslate: false\r\n",
    );
    expect(terms[0]?.canonical).toBe("a #b");
    expect(terms[0]?.en).toEqual(["a, b", "c"]);
    expect(() =>
      parseTermsYaml(
        "terms:\n  - canonical: 'abc\n    ja: []\n    en: []\n    abbreviations: []\n    doNotTranslate: false\n",
      ),
    ).toThrow(/unterminated/);
    expect(() =>
      parseTermsYaml(
        "terms:\n  - canonical: x\n    ja: [a\n    en: []\n    abbreviations: []\n    doNotTranslate: false\n",
      ),
    ).toThrow(/unterminated/);
  });

  it("rejects duplicate canonical entries and NFKC-equivalent forms", () => {
    const duplicate = `terms:
  - canonical: cache
    ja: []
    en: []
    abbreviations: []
    doNotTranslate: false
  - canonical: Cache
    ja: []
    en: []
    abbreviations: []
    doNotTranslate: true
`;
    expect(() => loadTermDictionary(duplicate)).toThrow(/duplicate term entry/);
    const nfkc = `terms:
  - canonical: SQLite
    ja: []
    en: []
    abbreviations: []
    doNotTranslate: true
  - canonical: other
    ja: []
    en: [ＳＱＬｉｔｅ]
    abbreviations: []
    doNotTranslate: false
`;
    expect(() => loadTermDictionary(nfkc)).toThrow(/listed by both/);
  });

  it("matches Japanese substrings and allows one form in several fields", () => {
    const dictionary = loadTermDictionary(`terms:
  - canonical: 認証
    ja: [認証]
    en: [auth]
    abbreviations: []
    doNotTranslate: false
`);
    expect(expandQuery("認証フロー", dictionary).matched).toHaveLength(1);
    const sameEntry = loadTermDictionary(`terms:
  - canonical: cache
    ja: [cache]
    en: [cache]
    abbreviations: []
    doNotTranslate: false
`);
    expect(sameEntry.terms).toHaveLength(1);
  });

  it("matches Latin terms adjacent to Japanese and keeps token semantics", () => {
    const dictionary = loadTermDictionary(TERMS);
    expect(expandQuery("SQLiteの設定", dictionary).doNotTranslate).toEqual(["SQLite"]);
    expect(expandQuery("cacheの設定", dictionary).expanded).toContain("キャッシュ");
    expect(expandQuery("認証auth", dictionary).matched).toHaveLength(1);
    // Whole Latin runs: no match inside another word or after a diacritic.
    expect(expandQuery("über", dictionary).matched).toEqual([]);
    expect(expandQuery("author", dictionary).matched).toEqual([]);
    expect(expandQuery("auth_token", dictionary).matched.map((entry) => entry.canonical)).toEqual([
      "認証",
    ]);
  });

  it("rejects empty flow-list items but allows a trailing comma", () => {
    const withComma = parseTermsYaml(
      "terms:\n  - canonical: x\n    ja: [a, b,]\n    en: []\n    abbreviations: []\n    doNotTranslate: false\n",
    );
    expect(withComma[0]?.ja).toEqual(["a", "b"]);
    for (const list of ["[a, , b]", "[,]", '["", a]']) {
      expect(() =>
        parseTermsYaml(
          `terms:\n  - canonical: x\n    ja: ${list}\n    en: []\n    abbreviations: []\n    doNotTranslate: false\n`,
        ),
      ).toThrow(/empty item/);
    }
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

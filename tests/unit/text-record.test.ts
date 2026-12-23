import { describe, expect, it } from "vitest";
import { normalizeText, textRecord, textSpans } from "../../src/retrieval/text-record.js";
import { textRecordSchema } from "../../src/shared/schemas.js";

describe("TextRecord", () => {
  it("keeps the original untouched and normalizes only for matching", () => {
    const input =
      "ＣＡＣＨＥ の Cache Key を `const cacheKey = 1` で更新する。src/retrieval/engine.ts と ERR_404 を参照。";
    const record = textRecord(input);
    expect(record.original).toBe(input);
    // Prose is NFKC + lowercased...
    expect(record.normalized).toContain("cache の cache key を");
    // ...while inline code, paths and identifiers keep their form.
    expect(record.normalized).toContain("`const cacheKey = 1`");
    expect(record.normalized).toContain("src/retrieval/engine.ts");
    expect(record.normalized).toContain("ERR_404");
    expect(record.language).toBe("mixed");
  });

  it("does not normalize inside fenced code", () => {
    const input = "Text ＣＡＣＨＥ\n```ts\nconst ＣＡＣＨＥ = 1;\n```\n";
    const normalized = normalizeText(input);
    expect(normalized).toContain("const ＣＡＣＨＥ = 1;");
    expect(normalized).toContain("text cache");
  });

  it("reports spans over the original in UTF-16 offsets", () => {
    const input = "キャッシュ cache 無効";
    const spans = textSpans(input);
    expect(spans[0]).toEqual({ start: 0, end: 6, lang: "ja" });
    expect(spans.some((span) => span.lang === "en")).toBe(true);
    for (const span of spans) {
      expect(span.start).toBeLessThan(span.end);
      expect(span.end).toBeLessThanOrEqual(input.length);
    }
    // The final span ends at the end of the original.
    expect(spans.at(-1)?.end).toBe(input.length);
  });

  it("treats the long-vowel mark and non-Latin scripts as not-English", () => {
    expect(textSpans("コーヒー").map((span) => span.lang)).toEqual(["ja"]);
    expect(textSpans("한국어").every((span) => span.lang !== "en")).toBe(true);
  });

  it("counts surrogate pairs as UTF-16 offsets", () => {
    const spans = textSpans("😀キャッシュ");
    expect(spans[0]).toEqual({ start: 0, end: 2, lang: "other" });
    expect(spans[1]).toEqual({ start: 2, end: 7, lang: "ja" });
  });

  it("handles an unclosed fence, full-width space and empty input", () => {
    expect(normalizeText("```ts\nconst ＣＡＣＨＥ = 1;")).toContain("const ＣＡＣＨＥ = 1;");
    expect(normalizeText("ＡＢＣ　ＤＥＦ")).toBe("abc def");
    expect(textRecord("")).toEqual({
      original: "",
      normalized: "",
      language: "unknown",
      spans: [],
      segments: [],
      translations: [],
      aliases: [],
      termRefs: [],
    });
  });

  it("matches the persisted schema and isolates caller arrays", () => {
    const aliases = ["cache"];
    const record = textRecord("キャッシュ", { aliases });
    aliases.push("mutated");
    expect(record.aliases).toEqual(["cache"]);
    expect(textRecordSchema.parse(record)).toEqual(record);
    const withTranslation = textRecord("キャッシュ", {
      translations: [
        {
          lang: "en",
          text: "cache",
          provenance: "dictionary",
          confidence: 0.9,
          createdAt: "2026-12-20T00:00:00.000Z",
        },
      ],
    });
    expect(textRecordSchema.parse(withTranslation)).toEqual(withTranslation);
  });

  it("pins the code-like decisions", () => {
    expect(normalizeText("Intl.Segmenter HTTPResponse")).toBe("Intl.Segmenter HTTPResponse");
    // A Japanese word after a dot is prose, not a dotted identifier.
    expect(normalizeText("Test.です")).toBe("test.です");
  });

  it("keeps tilde fences and only treats a line-start fence as code", () => {
    expect(normalizeText("~~~ts\nconst ＣＡＣＨＥ = 1;\n~~~")).toContain("const ＣＡＣＨＥ = 1;");
    expect(normalizeText("approx ~~~ value ＣＡＣＨＥ")).toBe("approx ~~~ value cache");
  });

  it("classifies pure inputs", () => {
    expect(textRecord("Hello world").language).toBe("en");
    expect(textRecord("キャッシュ").language).toBe("ja");
    expect(textRecord("12345").language).toBe("unknown");
  });

  it("segments by language and passes translations, aliases and term refs", () => {
    const record = textRecord("キャッシュ cache", {
      aliases: ["cache"],
      termRefs: ["term-cache"],
      translations: [
        {
          lang: "en",
          text: "cache",
          provenance: "dictionary",
          confidence: 0.9,
          createdAt: "2026-12-20T00:00:00.000Z",
        },
      ],
    });
    expect(record.segments).toEqual(expect.arrayContaining(["キャッシュ", "cache"]));
    expect(record.aliases).toEqual(["cache"]);
    expect(record.termRefs).toEqual(["term-cache"]);
    expect(record.translations[0]?.provenance).toBe("dictionary");
  });
});

import { describe, expect, it } from "vitest";
import { classifyQuery, planQuery } from "../../src/retrieval/planner.js";
import {
  analyze,
  detectLanguage,
  normalizeForMatching,
  segmentJapanese,
  splitIdentifier,
} from "../../src/retrieval/text.js";

describe("text", () => {
  it("normalizes for matching only", () => {
    expect(normalizeForMatching("ＡＢＣ")).toBe("abc");
  });

  it("detects languages", () => {
    expect(detectLanguage("キャッシュ")).toBe("ja");
    expect(detectLanguage("cache")).toBe("en");
    expect(detectLanguage("キャッシュ cache")).toBe("mixed");
    expect(detectLanguage("123")).toBe("unknown");
  });

  it("splits CamelCase and snake_case", () => {
    expect(splitIdentifier("parseHTTPResponse")).toEqual(["parse", "HTTP", "Response"]);
    expect(splitIdentifier("get_user_id")).toEqual(["get", "user", "id"]);
  });

  it("segments Japanese into word-like parts", () => {
    const parts = segmentJapanese("キャッシュキーを更新する");
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toContain("キャッシュ");
  });

  it("indexes original, lowercase, and split forms", () => {
    const tokens = analyze("getUserId");
    expect(tokens).toContain("getUserId");
    expect(tokens).toContain("getuserid");
    expect(tokens).toContain("user");
  });
});

describe("planner", () => {
  it("classifies query kinds", () => {
    expect(classifyQuery("")).toBe("empty");
    expect(classifyQuery("TS2345")).toBe("error-code");
    expect(classifyQuery("SQLITE_BUSY")).toBe("error-code");
    expect(classifyQuery("getUserId")).toBe("identifier");
    expect(classifyQuery("src/retrieval/engine.ts")).toBe("path");
    expect(classifyQuery("キャッシュの更新方法")).toBe("natural");
    expect(classifyQuery("キャッシュ cache key")).toBe("mixed");
  });

  it("extracts exact terms", () => {
    const plan = planQuery('"TS2345" getUserId');
    expect(plan.exactTerms).toContain("TS2345");
    expect(plan.exactTerms).toContain("getUserId");
    expect(plan.exactTerms).toContain("getuserid");
  });
});

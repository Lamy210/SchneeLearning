import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

let db: DatabaseSync;
let engine: SearchEngine;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  engine = new SearchEngine(db);
  engine.upsertDocument({
    id: "ja",
    kind: "lesson",
    scopeKey: "org-a__repo-a",
    title: "キャッシュキーの注意",
    text: "キャッシュキーを変更したら古いエントリの削除方法を文書化する。",
  });
  engine.upsertDocument({
    id: "en",
    kind: "lesson",
    scopeKey: "org-a__repo-a",
    title: "Cache key notes",
    text: "When updating a cache key, document how stale entries are removed.",
  });
  engine.upsertDocument({
    id: "ident",
    kind: "fact",
    scopeKey: "org-a__repo-a",
    title: "getUserId and TS2345",
    text: "The getUserId helper triggers TS2345 in src/user.ts.",
  });
  engine.upsertDocument({
    id: "revoked",
    kind: "lesson",
    scopeKey: "org-a__repo-a",
    title: "Old cache advice",
    text: "キャッシュキーを削除せずに上書きする。",
    status: "revoked",
  });
  engine.upsertDocument({
    id: "other",
    kind: "lesson",
    scopeKey: "org-b__repo-b",
    title: "Other org cache",
    text: "キャッシュキー other org secret.",
  });
  engine.rebuildFeatures();
});

afterEach(() => {
  db.close();
});

describe("search engine", () => {
  it("finds Japanese knowledge", () => {
    const result = engine.search("キャッシュキー", { scopeKey: "org-a__repo-a" });
    expect(result.hits.map((hit) => hit.documentId)).toContain("ja");
  });

  it("finds English knowledge", () => {
    const result = engine.search("cache key", { scopeKey: "org-a__repo-a" });
    expect(result.hits.map((hit) => hit.documentId)).toContain("en");
  });

  it("finds identifiers", () => {
    const result = engine.search("getUserId", { scopeKey: "org-a__repo-a" });
    expect(result.hits.map((hit) => hit.documentId)).toContain("ident");
  });

  it("ranks error codes exactly", () => {
    const result = engine.search("TS2345", { scopeKey: "org-a__repo-a" });
    expect(result.hits[0]?.documentId).toBe("ident");
  });

  it("handles mixed Japanese/English queries", () => {
    const result = engine.search("キャッシュ cache", { scopeKey: "org-a__repo-a" });
    const ids = result.hits.map((hit) => hit.documentId);
    expect(ids).toContain("ja");
    expect(ids).toContain("en");
  });

  it("never returns revoked or out-of-scope documents", () => {
    for (const query of ["キャッシュキー", "cache key", "getUserId"]) {
      const ids = engine
        .search(query, { scopeKey: "org-a__repo-a" })
        .hits.map((hit) => hit.documentId);
      expect(ids).not.toContain("revoked");
      expect(ids).not.toContain("other");
    }
  });

  it("filters by scope", () => {
    const result = engine.search("other org cache", { scopeKey: "org-b__repo-b" });
    expect(result.hits.map((hit) => hit.documentId)).toEqual(["other"]);
  });

  it("is deterministic", () => {
    const first = engine
      .search("キャッシュ", { scopeKey: "org-a__repo-a" })
      .hits.map((hit) => hit.documentId);
    const second = engine
      .search("キャッシュ", { scopeKey: "org-a__repo-a" })
      .hits.map((hit) => hit.documentId);
    expect(second).toEqual(first);
  });

  it("returns noAnswer for unrelated queries", () => {
    const result = engine.search("zzzq wobble", { scopeKey: "org-a__repo-a" });
    expect(result.noAnswer).toBe(true);
    expect(result.hits).toEqual([]);
  });

  it("reports match evidence and arm degradation", () => {
    const result = engine.search("cache key", { scopeKey: "org-a__repo-a" });
    expect(result.hits[0]?.arms.length).toBeGreaterThan(0);
    expect(Array.isArray(result.plan.degraded)).toBe(true);
  });

  it("truncates to the token budget", () => {
    const result = engine.search("cache key", { scopeKey: "org-a__repo-a", budgetTokens: 10 });
    expect(result.truncated).toBe(true);
    expect(result.hits.length).toBeLessThan(3);
  });
});

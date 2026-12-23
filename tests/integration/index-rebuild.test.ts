import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { clearSearchIndex, runIndexRebuild } from "../../src/cli/commands/index-rebuild.js";
import { runInit } from "../../src/cli/commands/init.js";
import { knowledgeRecordPath } from "../../src/memory/git/paths.js";
import { migrate } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { newId } from "../../src/shared/ids.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function count(db: DatabaseSync, sql: string, ...params: string[]): number {
  return (db.prepare(sql).get(...params) as { n: number }).n;
}

describe("index rebuild (SRCH-013)", () => {
  it("clears one scope and leaves the other intact", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db);
      const engine = new SearchEngine(db);
      for (const [id, scope] of [
        ["a1", "org-a__repo-a"],
        ["a2", "org-a__repo-a"],
        ["b1", "org-a__repo-b"],
      ] as const) {
        engine.upsertDocument({
          id,
          kind: "lesson",
          scopeKey: scope,
          title: id,
          text: `text ${id}`,
        });
      }
      engine.rebuildFeatures();
      // An unmapped FTS row (legacy corruption) is swept as well.
      db.prepare(
        "INSERT INTO doc_bm25 (id, title, body, tags) VALUES ('orphan', 't', 'o', '')",
      ).run();
      expect(clearSearchIndex(db, "org-a__repo-a")).toBe(2);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_meta")).toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_bm25")).toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_bm25_map")).toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_features")).toBe(1);
      expect(clearSearchIndex(db, "org-a__repo-a")).toBe(0);
      expect(clearSearchIndex(db)).toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_meta")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_bm25")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_trigram_map")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("rebuilds an initialized repository and refuses an uninitialized one", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-rebuild-"));
    const cwd = dir;
    expect(() => runIndexRebuild({ cwd })).toThrow(/database not found/);
    runInit({ cwd });
    writeFileSync(
      join(cwd, "schnee.config.json"),
      JSON.stringify({ schemaVersion: 1, organizationId: "org-a", repositoryId: "repo-a" }),
    );
    expect(runIndexRebuild({ cwd })).toEqual(
      expect.objectContaining({ cleared: 0, scanned: 0, errors: [] }),
    );
    expect(() => runIndexRebuild({ cwd, all: true, scopeKey: "org-a__repo-a" })).toThrow(
      /mutually exclusive/,
    );
    expect(() => runIndexRebuild({ cwd, scopeKey: "org-z__repo-z" })).toThrow(/configured grants/);
    // A malformed record is reported, not silently dropped.
    const badPath = knowledgeRecordPath(cwd, "lesson", newId("kn"), 1);
    mkdirSync(join(badPath, ".."), { recursive: true });
    writeFileSync(badPath, "{");
    const withError = runIndexRebuild({ cwd });
    expect(withError.errors).toHaveLength(1);
  });
});

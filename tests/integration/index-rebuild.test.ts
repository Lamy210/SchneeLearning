import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { clearSearchIndex, runIndexRebuild } from "../../src/cli/commands/index-rebuild.js";
import { runInit } from "../../src/cli/commands/init.js";
import { migrate } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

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
      expect(clearSearchIndex(db, "org-a__repo-a")).toBe(2);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_meta")).toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_bm25")).toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_bm25_map")).toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_features")).toBe(1);
      expect(clearSearchIndex(db, "org-a__repo-a")).toBe(0);
      expect(clearSearchIndex(db)).toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_meta")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM doc_trigram_map")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("rebuilds an initialized repository and refuses an uninitialized one", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-rebuild-"));
    expect(() => runIndexRebuild({ cwd: dir as string })).toThrow(/database not found/);
    runInit({ cwd: dir });
    writeFileSync(
      join(dir, "schnee.config.json"),
      JSON.stringify({ schemaVersion: 1, organizationId: "org-a", repositoryId: "repo-a" }),
    );
    expect(runIndexRebuild({ cwd: dir })).toEqual(
      expect.objectContaining({ cleared: 0, scanned: 0, errors: [] }),
    );
  });
});

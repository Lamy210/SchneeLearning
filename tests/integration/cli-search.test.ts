import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runSearch } from "../../src/cli/commands/search.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function setupCwd(): string {
  dir = mkdtempSync(join(tmpdir(), "schnee-search-cli-"));
  const schneeDir = join(dir, ".schnee", "local");
  mkdirSync(schneeDir, { recursive: true });
  writeFileSync(
    join(dir, "schnee.config.json"),
    JSON.stringify({ organizationId: "org-a", repositoryId: "repo-a" }),
  );
  const db = openDatabase(join(schneeDir, "schnee.db"));
  try {
    migrate(db);
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "d1",
      kind: "lesson",
      scopeKey: "org-a__repo-a",
      title: "認証トークン",
      text: "認証は短命トークンを使う。",
    });
  } finally {
    db.close();
  }
  return dir;
}

describe("schnee search (CLI without client, task 7.5)", () => {
  it("searches the local index without an MCP connection", () => {
    const cwd = setupCwd();
    const result = runSearch({ cwd, query: "認証", limit: 5 });
    expect(result.noAnswer).toBe(false);
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits[0]?.documentId).toBe("d1");
    expect(result.plan.klass).toBeTruthy();
    expect(result.plan.classificationReason).toBeTruthy();
  });

  it("returns noAnswer for unmatched queries", () => {
    const cwd = setupCwd();
    const result = runSearch({ cwd, query: "xyznonexistent", limit: 5 });
    expect(result.noAnswer).toBe(true);
    expect(result.hits).toEqual([]);
  });

  it("throws when the database does not exist", () => {
    const cwd = mkdtempSync(join(tmpdir(), "schnee-search-cli-"));
    dir = cwd;
    writeFileSync(
      join(cwd, "schnee.config.json"),
      JSON.stringify({ organizationId: "org-a", repositoryId: "repo-a" }),
    );
    expect(() => runSearch({ cwd, query: "test" })).toThrow("database not found");
  });

  it("throws when config is missing required fields", () => {
    const cwd = mkdtempSync(join(tmpdir(), "schnee-search-cli-"));
    dir = cwd;
    // The database check runs before config validation, so the directory
    // must exist (with an empty or missing db file) to reach the config guard.
    const schneeDir = join(cwd, ".schnee", "local");
    mkdirSync(schneeDir, { recursive: true });
    writeFileSync(join(schneeDir, "schnee.db"), "");
    writeFileSync(join(cwd, "schnee.config.json"), JSON.stringify({ organizationId: "org-a" }));
    expect(() => runSearch({ cwd, query: "test" })).toThrow(
      "must set organizationId and repositoryId",
    );
  });
});

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../../src/cli/commands/init.js";
import { captureStagedPaths, commitSchneePathsOnly } from "../../src/memory/git/commit.js";
import { resolveSchneePath } from "../../src/memory/git/paths.js";

let dir: string | undefined;

function git(cwd: string, args: string[]) {
  execFileSync("git", args, { cwd });
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("path-limited schnee git commit", () => {
  it("commits only Schnee paths and preserves foreign staged files", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-git-commit-"));
    git(dir, ["init"]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Test"]);
    git(dir, ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"]);
    runInit({ cwd: dir });

    writeFileSync(join(dir, "foreign.txt"), "keep me staged\n");
    const schneeFile = resolveSchneePath(dir, "knowledge", "lesson", "kn_commit_test.json");
    mkdirSync(join(schneeFile, ".."), { recursive: true });
    writeFileSync(schneeFile, '{ "schemaVersion": 1 }\n');

    git(dir, ["add", "foreign.txt"]);
    git(dir, ["add", ".schnee/knowledge/lesson/kn_commit_test.json"]);

    expect(captureStagedPaths(dir).sort()).toEqual(
      [".schnee/knowledge/lesson/kn_commit_test.json", "foreign.txt"].sort(),
    );

    const result = commitSchneePathsOnly({
      cwd: dir,
      paths: [".schnee/knowledge/lesson/kn_commit_test.json"],
      message: "schnee: test path-limited commit",
    });
    expect(result.commitSha).toMatch(/^[a-f0-9]{40,64}$/);
    expect(result.preservedForeignStaged).toEqual(["foreign.txt"]);
    expect(captureStagedPaths(dir)).toEqual(["foreign.txt"]);
  });
});

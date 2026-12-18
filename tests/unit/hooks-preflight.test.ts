import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runHooksInstall } from "../../src/cli/commands/hooks.js";
import { runHookPreflight } from "../../src/hooks/preflight.js";

let dir: string | undefined;

function initGitRepo(path: string): void {
  execFileSync("git", ["init"], { cwd: path });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: path });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: path });
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("runHookPreflight", () => {
  it("passes when no hooks are configured", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-hooks-"));
    initGitRepo(dir);
    const result = runHookPreflight(dir);
    expect(result.ok).toBe(true);
    expect(result.conflicts).toHaveLength(0);
  });

  it("detects a foreign pre-commit hook", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-hooks-"));
    initGitRepo(dir);
    const hookPath = join(dir, ".git", "hooks", "pre-commit");
    writeFileSync(hookPath, "#!/bin/sh\necho custom\n");
    const result = runHookPreflight(dir);
    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.kind === "git-hook" && c.path === hookPath)).toBe(true);
  });

  it("ignores lefthook-managed hooks", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-hooks-"));
    initGitRepo(dir);
    writeFileSync(
      join(dir, ".git", "hooks", "pre-commit"),
      "#!/usr/bin/env sh\n# lefthook\nexec lefthook run pre-commit\n",
    );
    const result = runHookPreflight(dir);
    expect(result.ok).toBe(true);
    expect(result.lefthookManaged).toBe(true);
  });

  it("detects husky hooks", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-hooks-"));
    initGitRepo(dir);
    mkdirSync(join(dir, ".husky"), { recursive: true });
    writeFileSync(join(dir, ".husky", "pre-commit"), "#!/bin/sh\nnpm test\n");
    const result = runHookPreflight(dir);
    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.kind === "husky")).toBe(true);
  });
});

describe("runHooksInstall", () => {
  it("refuses install when foreign hooks exist without --yes", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-hooks-"));
    initGitRepo(dir);
    writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho legacy\n");
    const result = runHooksInstall({ cwd: dir });
    expect(result.installed).toBe(false);
    expect(result.preflight.ok).toBe(false);
  });

  it("installs lefthook when hooks are clean", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-hooks-"));
    initGitRepo(dir);
    if (!existsSync(join(process.cwd(), "node_modules", ".bin", "lefthook"))) {
      return;
    }
    copyFileSync(join(process.cwd(), ".lefthook.yml"), join(dir, ".lefthook.yml"));
    const result = runHooksInstall({ cwd: dir });
    expect(result.installed).toBe(true);
    expect(runHookPreflight(dir).lefthookManaged).toBe(true);
  });
});

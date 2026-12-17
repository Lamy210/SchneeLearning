import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runVerifyAttest, runVerifyCheck } from "../../src/cli/commands/verify.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

describe("verify", () => {
  it("creates an attestation and detects worktree changes", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-verify-"));
    writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "x", scripts: {} })}\n`);
    writeFileSync(join(dir, ".gitignore"), ".schnee/local/\n");
    git(dir, "init");
    git(dir, "add", ".");
    git(dir, "-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-m", "init");

    const { attestation, path } = runVerifyAttest({ cwd: dir, checks: [] });
    expect(attestation.subject.dirty).toBe(false);
    expect(attestation.result).toBe("passed");
    expect(runVerifyCheck(dir, path).ok).toBe(true);

    writeFileSync(join(dir, "new.txt"), "change\n");
    const after = runVerifyCheck(dir, path);
    expect(after.ok).toBe(false);
    expect(after.mismatches).toContain("dirty");
  });
});

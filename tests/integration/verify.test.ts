import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runVerifyAttest, runVerifyCheck } from "../../src/cli/commands/verify.js";
import { readAttestation } from "../../src/verify/attestation.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function repository(): string {
  const cwd = mkdtempSync(join(tmpdir(), "schnee-verify-"));
  writeFileSync(
    join(cwd, "package.json"),
    `${JSON.stringify({ name: "x", scripts: { noop: 'node -e "process.exit(0)"' } })}\n`,
  );
  writeFileSync(join(cwd, ".gitignore"), ".schnee/local/\n");
  git(cwd, "init");
  git(cwd, "add", ".");
  git(cwd, "-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-m", "init");
  return cwd;
}

describe("verify", () => {
  it("creates a passing attestation and detects worktree changes", () => {
    dir = repository();
    const { attestation, path } = runVerifyAttest({ cwd: dir, checks: ["noop"] });
    expect(attestation.subject.dirty).toBe(false);
    expect(attestation.result).toBe("passed");
    expect(runVerifyCheck(dir, path).ok).toBe(true);

    writeFileSync(join(dir, "new.txt"), "change\n");
    const after = runVerifyCheck(dir, path);
    expect(after.ok).toBe(false);
    expect(after.mismatches).toContain("dirty");
  });

  it("does not mark an empty check list as passed", () => {
    dir = repository();
    const { attestation } = runVerifyAttest({ cwd: dir, checks: [] });
    expect(attestation.result).toBe("failed");
  });

  it("detects tampered attestation content", () => {
    dir = repository();
    const { attestation, path } = runVerifyAttest({ cwd: dir, checks: ["noop"] });
    const tampered = readAttestation(path);
    const first = tampered.checks[0];
    if (!first) throw new Error("missing check");
    tampered.checks[0] = { ...first, exitCode: 1 };
    writeFileSync(path, JSON.stringify(tampered));
    const result = runVerifyCheck(dir, path);
    expect(result.ok).toBe(false);
    expect(result.mismatches.some((m) => m === "contentHash" || m === "result-consistency")).toBe(
      true,
    );
    expect(attestation.checks[0]?.exitCode).toBe(0);
  });

  it("detects changed untracked content with an unchanged status", () => {
    dir = repository();
    writeFileSync(join(dir, "untracked.txt"), "one");
    const { path } = runVerifyAttest({ cwd: dir, checks: ["noop"] });
    expect(runVerifyCheck(dir, path).ok).toBe(true);
    writeFileSync(join(dir, "untracked.txt"), "two");
    expect(runVerifyCheck(dir, path).ok).toBe(false);
  });
});

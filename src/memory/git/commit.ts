import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import {
  GIT_TRACKED_ROOTS,
  normalizeRepoRelative,
  resolveSchneePath,
  schneeRoot,
} from "./paths.js";

const MERGE_CONFLICT = /^<{7}\s/m;

export interface PathLimitedCommitInput {
  cwd: string;
  /** Repository-relative paths under `.schnee/` (e.g. `.schnee/knowledge/...`). */
  paths: readonly string[];
  message: string;
}

export interface PathLimitedCommitResult {
  commitSha: string;
  paths: string[];
  /** Staged paths outside this commit that remained staged (GOV-006). */
  preservedForeignStaged: string[];
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function assertInsideGitRepo(cwd: string): void {
  try {
    runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    throw new Error("not a git repository");
  }
}

/** Validates a repo-relative `.schnee/` path is under an allowed tracked root. */
export function assertRepoRelativeSchneePath(repoRelative: string): string {
  const normalized = normalizeRepoRelative(repoRelative);
  if (!normalized.startsWith(".schnee/")) {
    throw new Error(`path must be under .schnee/: ${repoRelative}`);
  }
  const withoutPrefix = normalized.slice(".schnee/".length);
  const root = withoutPrefix.split("/")[0];
  if (root === undefined || !(GIT_TRACKED_ROOTS as readonly string[]).includes(root)) {
    throw new Error(`path not in Git-tracked Schnee roots: ${repoRelative}`);
  }
  return normalized;
}

export function captureStagedPaths(cwd: string): string[] {
  const output = runGit(cwd, ["diff", "--cached", "--name-only"]);
  if (output.length === 0) return [];
  return output.split("\n").map((line) => normalizeRepoRelative(line));
}

function assertNoMergeMarkers(cwd: string, repoRelativePaths: readonly string[]): void {
  for (const path of repoRelativePaths) {
    const abs = resolve(cwd, path);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, "utf8");
    if (MERGE_CONFLICT.test(text)) {
      throw new Error(`merge conflict markers in ${path}`);
    }
  }
}

export function withGitMemoryLock<T>(cwd: string, fn: () => T): T {
  const lockPath = resolveSchneePath(cwd, "local", "locks", "git-memory.lock");
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  let fd: number;
  try {
    fd = openSync(lockPath, "wx");
  } catch {
    throw new Error("git memory lock held by another process");
  }
  try {
    return fn();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}

/**
 * Commits only the given `.schnee/` paths via `git commit --only`, without
 * staging unrelated worktree changes (GOV-006).
 */
export function commitSchneePathsOnly(input: PathLimitedCommitInput): PathLimitedCommitResult {
  const cwd = resolve(input.cwd);
  assertInsideGitRepo(cwd);
  const paths = [...new Set(input.paths.map(assertRepoRelativeSchneePath))].sort();
  if (paths.length === 0) throw new Error("no paths to commit");
  if (input.message.trim().length === 0) throw new Error("commit message is required");

  return withGitMemoryLock(cwd, () => {
    const stagedBefore = new Set(captureStagedPaths(cwd));
    const foreignBefore = [...stagedBefore].filter((path) => !paths.includes(path));

    assertNoMergeMarkers(cwd, paths);

    for (const path of paths) {
      const abs = resolve(cwd, path);
      if (!existsSync(abs)) {
        throw new Error(`missing file to commit: ${path}`);
      }
      const underSchnee = relative(schneeRoot(cwd), abs);
      if (underSchnee.startsWith("..")) {
        throw new Error(`path escapes .schnee: ${path}`);
      }
    }

    runGit(cwd, ["commit", "--only", "-m", input.message, "--", ...paths]);
    const commitSha = runGit(cwd, ["rev-parse", "HEAD"]);
    const stagedAfter = new Set(captureStagedPaths(cwd));
    const preservedForeignStaged = foreignBefore.filter((path) => stagedAfter.has(path));

    return { commitSha, paths, preservedForeignStaged };
  });
}

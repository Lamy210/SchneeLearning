import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export type HookConflictKind = "git-hook" | "husky";

export interface HookConflict {
  kind: HookConflictKind;
  path: string;
  detail: string;
}

export interface HookPreflightResult {
  ok: boolean;
  lefthookManaged: boolean;
  conflicts: HookConflict[];
}

const HOOK_NAMES = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "post-update",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
] as const;

function isLefthookHookContent(content: string): boolean {
  const normalized = content.toLowerCase();
  return normalized.includes("lefthook") || normalized.includes("#!/usr/bin/env lefthook");
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function listForeignGitHooks(cwd: string): HookConflict[] {
  const hooksDir = join(cwd, ".git", "hooks");
  if (!existsSync(hooksDir)) return [];

  const conflicts: HookConflict[] = [];
  for (const name of HOOK_NAMES) {
    const path = join(hooksDir, name);
    if (!existsSync(path)) continue;
    const stats = statSync(path);
    if (!stats.isFile() || stats.size === 0) continue;
    const content = readText(path) ?? "";
    if (isLefthookHookContent(content)) continue;
    conflicts.push({
      kind: "git-hook",
      path,
      detail: `non-lefthook ${name} hook (${stats.size} bytes)`,
    });
  }
  return conflicts;
}

function listHuskyConflicts(cwd: string): HookConflict[] {
  const huskyDir = join(cwd, ".husky");
  if (!existsSync(huskyDir)) return [];

  const conflicts: HookConflict[] = [];
  for (const entry of readdirSync(huskyDir)) {
    if (entry.startsWith("_")) continue;
    const path = join(huskyDir, entry);
    if (!statSync(path).isFile()) continue;
    const content = readText(path) ?? "";
    if (content.trim().length === 0) continue;
    conflicts.push({
      kind: "husky",
      path,
      detail: `husky hook ${entry}`,
    });
  }
  return conflicts;
}

function hasLefthookManagedHooks(cwd: string): boolean {
  const preCommit = join(cwd, ".git", "hooks", "pre-commit");
  if (!existsSync(preCommit)) return false;
  const content = readText(preCommit);
  return content !== undefined && isLefthookHookContent(content);
}

/** Detect hooks that would be overwritten by a blind `lefthook install` (QG-103). */
export function runHookPreflight(cwd: string): HookPreflightResult {
  const conflicts = [...listForeignGitHooks(cwd), ...listHuskyConflicts(cwd)];
  return {
    ok: conflicts.length === 0,
    lefthookManaged: hasLefthookManagedHooks(cwd),
    conflicts,
  };
}

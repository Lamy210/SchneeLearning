import { join, normalize, relative, resolve, sep } from "node:path";

const SCHNEE_ROOT = ".schnee";

/** Allowed Git-tracked roots under `.schnee/` (DATA §15). */
export const GIT_TRACKED_ROOTS = [
  "knowledge",
  "skills",
  "policies",
  "governance",
  "sessions",
  "verify",
  "evaluation",
] as const;

export function schneeRoot(cwd: string): string {
  return join(cwd, SCHNEE_ROOT);
}

/**
 * Resolves a relative path under `.schnee/` and rejects traversal outside it.
 */
export function resolveSchneePath(cwd: string, ...segments: string[]): string {
  const root = resolve(schneeRoot(cwd));
  const target = resolve(root, ...segments);
  const rel = relative(root, target);
  if (rel.startsWith("..") || rel.includes(`..${sep}`)) {
    throw new Error(`path escapes .schnee: ${segments.join("/")}`);
  }
  return target;
}

export function governanceScopeDir(cwd: string, scopeKey: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(scopeKey)) {
    throw new Error(`invalid scopeKey for governance path: ${scopeKey}`);
  }
  return resolveSchneePath(cwd, "governance", scopeKey);
}

export function approvalRecordPath(cwd: string, scopeKey: string, approvalId: string): string {
  if (!/^ap_[0-9A-HJKMNP-TV-Z]{26}$/.test(approvalId)) {
    throw new Error(`invalid approval id: ${approvalId}`);
  }
  return join(governanceScopeDir(cwd, scopeKey), "approvals", `${approvalId}.json`);
}

export function revocationRecordPath(cwd: string, scopeKey: string, revocationId: string): string {
  if (!/^rv_[0-9A-HJKMNP-TV-Z]{26}$/.test(revocationId)) {
    throw new Error(`invalid revocation id: ${revocationId}`);
  }
  return join(governanceScopeDir(cwd, scopeKey), "revocations", `${revocationId}.json`);
}

export function knowledgeRecordPath(
  cwd: string,
  kind: string,
  knowledgeId: string,
  version: number,
): string {
  if (!/^[a-z_]+$/.test(kind)) throw new Error(`invalid knowledge kind path: ${kind}`);
  if (!/^kn_[0-9A-HJKMNP-TV-Z]{26}$/.test(knowledgeId)) {
    throw new Error(`invalid knowledge id: ${knowledgeId}`);
  }
  return resolveSchneePath(cwd, "knowledge", kind, knowledgeId, `${version}.json`);
}

export function principalRecordPath(cwd: string, scopeKey: string, principalId: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(scopeKey)) {
    throw new Error(`invalid scopeKey for governance path: ${scopeKey}`);
  }
  if (!/^pr_[a-zA-Z0-9_-]+$/.test(principalId)) {
    throw new Error(`invalid principal id: ${principalId}`);
  }
  return join(governanceScopeDir(cwd, scopeKey), "principals", `${principalId}.json`);
}

export function grantRecordPath(cwd: string, scopeKey: string, grantId: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(scopeKey)) {
    throw new Error(`invalid scopeKey for governance path: ${scopeKey}`);
  }
  if (!/^sg_[0-9A-HJKMNP-TV-Z]{26}$/.test(grantId)) {
    throw new Error(`invalid grant id: ${grantId}`);
  }
  return join(governanceScopeDir(cwd, scopeKey), "grants", `${grantId}.json`);
}

export function normalizeRepoRelative(path: string): string {
  return normalize(path).replaceAll("\\", "/");
}

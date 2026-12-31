import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { atomicWriteJson } from "../memory/git/atomic.js";
import { commitSchneePathsOnly } from "../memory/git/commit.js";
import {
  approvalRecordPath,
  governanceScopeDir,
  revocationRecordPath,
} from "../memory/git/paths.js";
import { newId } from "../shared/ids.js";
import {
  type ApprovalRecord,
  approvalRecordSchema,
  type RevocationRecord,
  revocationRecordSchema,
} from "../shared/schemas.js";
import { approvalRecordHash, assertApprovalHash } from "./approval-hash.js";
import { revocationRecordHash } from "./revocation-hash.js";

export interface ChainEntry {
  kind: "approval" | "revocation";
  record: ApprovalRecord | RevocationRecord;
}

export function loadGovernanceChain(cwd: string, scopeKey: string): ChainEntry[] {
  const base = governanceScopeDir(cwd, scopeKey);
  const entries: ChainEntry[] = [];
  for (const folder of ["approvals", "revocations"] as const) {
    const dir = join(base, folder);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const raw = JSON.parse(readFileSync(join(dir, name), "utf8")) as unknown;
      if (folder === "approvals") {
        entries.push({ kind: "approval", record: approvalRecordSchema.parse(raw) });
      } else {
        entries.push({ kind: "revocation", record: revocationRecordSchema.parse(raw) });
      }
    }
  }
  return entries.sort((a, b) => a.record.chainPosition - b.record.chainPosition);
}

export interface ChainVerification {
  ok: boolean;
  errors: string[];
}

function verifyLinkage(entries: readonly ChainEntry[]): ChainVerification {
  const errors: string[] = [];
  let expectedPrev: string | null = null;
  // GOV-002: detect divergent chains (two records sharing the same prevHash).
  const prevHashCounts = new Map<string | null, number>();
  for (const entry of entries) {
    const count = prevHashCounts.get(entry.record.prevHash) ?? 0;
    prevHashCounts.set(entry.record.prevHash, count + 1);
  }
  for (const [hash, count] of prevHashCounts) {
    // Two records sharing any parent — including null (two geneses) — are a
    // fork. GOV-002 requires verification to fail without auto-repair.
    if (count > 1) {
      errors.push(`divergent chain: ${count} records share prevHash ${hash ?? "null"}`);
    }
  }
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    const { record } = entry;
    if (record.chainPosition !== index) {
      errors.push(`chainPosition ${record.chainPosition} expected ${index}`);
    }
    if (record.prevHash !== expectedPrev) {
      errors.push(`prevHash mismatch at position ${index}`);
    }
    try {
      if (entry.kind === "approval") {
        assertApprovalHash(entry.record as ApprovalRecord);
      } else {
        assertRevocationHash(entry.record as RevocationRecord);
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    expectedPrev = record.hash;
  }
  return { ok: errors.length === 0, errors };
}

function assertRevocationHash(record: RevocationRecord): void {
  const expected = revocationRecordHash(record);
  if (record.hash !== expected) {
    throw new Error(`revocation hash mismatch for ${record.id}`);
  }
}

export function verifyGovernanceChain(cwd: string, scopeKey: string): ChainVerification {
  const entries = loadGovernanceChain(cwd, scopeKey);
  return verifyLinkage(entries);
}

/**
 * Updates the governance ref for a scope using CAS (Compare-And-Swap).
 * Throws if the current ref value does not match `expectedOldOid` (GOV-002 / GOV-012).
 *
 * @param expectedOldOid - The expected current value of the ref. Pass `undefined`
 *   or `null` to assert the ref does not yet exist (creation).
 */
export function updateGovernanceRef(
  cwd: string,
  scopeKey: string,
  newOid: string,
  expectedOldOid?: string | null,
): void {
  const ref = `refs/schnee/governance/${scopeKey}`;
  const args = ["update-ref", ref, newOid];
  if (expectedOldOid !== undefined) {
    // git update-ref expects the empty string for "ref does not exist"
    args.push(expectedOldOid ?? "");
  }
  try {
    execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });
  } catch (error) {
    const stderr =
      error instanceof Error && "stderr" in error
        ? String((error as { stderr?: unknown }).stderr)
        : "";
    throw new Error(
      `governance ref CAS failed for ${ref}: ${stderr || "concurrent modification detected"}`,
    );
  }
}

/** Reads the current OID of the governance ref for a scope, or null if it does not exist. */
export function readGovernanceRef(cwd: string, scopeKey: string): string | null {
  const ref = `refs/schnee/governance/${scopeKey}`;
  try {
    return execFileSync("git", ["rev-parse", "--verify", ref], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Commits all pending governance records (approvals + revocations) for a scope
 * in a single path-limited commit, then updates the governance ref via CAS (GOV-012).
 *
 * Returns the commit SHA, or undefined if there was nothing to commit.
 * Throws if the CAS update fails due to concurrent modification.
 */
export function commitGovernanceChain(
  cwd: string,
  scopeKey: string,
  message: string,
): string | undefined {
  const base = governanceScopeDir(cwd, scopeKey);
  const paths: string[] = [];
  for (const folder of ["approvals", "revocations"] as const) {
    const dir = join(base, folder);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const abs = join(dir, name);
      // Convert to repo-relative path for commitSchneePathsOnly.
      const rel = relative(cwd, abs).replaceAll("\\", "/");
      paths.push(rel);
    }
  }
  if (paths.length === 0) return undefined;

  // Snapshot the current ref value BEFORE committing for CAS.
  const expectedOldOid = readGovernanceRef(cwd, scopeKey);

  // Stage governance files before committing. New records are untracked and
  // `git commit --only` cannot see them without an explicit `git add`.
  execFileSync("git", ["add", "--", ...paths], { cwd, stdio: "ignore" });
  const result = commitSchneePathsOnly({ cwd, paths, message });

  // CAS update: if another process committed between our snapshot and now,
  // this throws and the caller must retry or abort.
  updateGovernanceRef(cwd, scopeKey, result.commitSha, expectedOldOid);

  return result.commitSha;
}

export type ApprovalDraft = Omit<ApprovalRecord, "hash" | "chainPosition" | "prevHash" | "id"> & {
  id?: string;
};

export interface AppendRecordOptions {
  /** When true, commits all pending governance records atomically (GOV-012). */
  autoCommit?: boolean;
  /** Commit message when autoCommit is true. Defaults to a generated message. */
  commitMessage?: string;
}

/**
 * Appends an approval record to the scope chain after hash verification of
 * existing entries. Optionally commits atomically via `autoCommit` (GOV-012).
 */
export function appendApprovalRecord(
  cwd: string,
  draft: ApprovalDraft,
  options: AppendRecordOptions = {},
): ApprovalRecord {
  const existing = loadGovernanceChain(cwd, draft.scopeKey);
  const verification = verifyLinkage(existing);
  if (!verification.ok) {
    throw new Error(`governance chain invalid: ${verification.errors.join("; ")}`);
  }
  const tail = existing.at(-1);
  const chainPosition = existing.length;
  const id = draft.id ?? newId("ap");
  const withoutHash = {
    ...draft,
    id,
    chainPosition,
    prevHash: tail?.record.hash ?? null,
  };
  const hash = approvalRecordHash(withoutHash);
  const record = approvalRecordSchema.parse({ ...withoutHash, hash });
  assertApprovalHash(record);
  const path = approvalRecordPath(cwd, draft.scopeKey, record.id);
  if (existsSync(path)) {
    throw new Error(`approval already exists: ${record.id}`);
  }
  atomicWriteJson(path, record);
  if (options.autoCommit === true) {
    const msg =
      options.commitMessage ??
      `governance: approve ${draft.subject.type} ${draft.subject.id} v${draft.subject.version}`;
    commitGovernanceChain(cwd, draft.scopeKey, msg);
  }
  return record;
}

export type RevocationDraft = Omit<
  RevocationRecord,
  "hash" | "chainPosition" | "prevHash" | "id"
> & { id?: string };

export function appendRevocationRecord(
  cwd: string,
  draft: RevocationDraft,
  options: AppendRecordOptions = {},
): RevocationRecord {
  const existing = loadGovernanceChain(cwd, draft.scopeKey);
  const verification = verifyLinkage(existing);
  if (!verification.ok) {
    throw new Error(`governance chain invalid: ${verification.errors.join("; ")}`);
  }
  const tail = existing.at(-1);
  const chainPosition = existing.length;
  const id = draft.id ?? newId("rv");
  const withoutHash = {
    ...draft,
    id,
    chainPosition,
    prevHash: tail?.record.hash ?? null,
  };
  const hash = revocationRecordHash(withoutHash);
  const record = revocationRecordSchema.parse({ ...withoutHash, hash });
  assertRevocationHash(record);
  const path = revocationRecordPath(cwd, draft.scopeKey, record.id);
  if (existsSync(path)) {
    throw new Error(`revocation already exists: ${record.id}`);
  }
  atomicWriteJson(path, record);
  if (options.autoCommit === true) {
    const subjectId = "id" in draft.subject ? draft.subject.id : "unknown";
    const msg = options.commitMessage ?? `governance: revoke ${draft.subject.type} ${subjectId}`;
    commitGovernanceChain(cwd, draft.scopeKey, msg);
  }
  return record;
}

/** Returns the latest decision for a subject, revocations taking precedence.
 *  Approvals require exact contentHash match (GOV-003) and manifestDigest match
 *  (GOV-011) when provided; revocations match by id+version only. */
export function subjectGovernanceState(
  cwd: string,
  scopeKey: string,
  subject: {
    type: string;
    id: string;
    version?: number;
    contentHash?: string;
    manifestDigest?: string;
  },
  options: { now?: () => Date } = {},
): "approved" | "revoked" | "none" {
  const entries = loadGovernanceChain(cwd, scopeKey);
  const verification = verifyLinkage(entries);
  if (!verification.ok) return "none";

  const nowMs = (options.now ?? (() => new Date()))().getTime();
  let state: "approved" | "revoked" | "none" = "none";
  for (const entry of entries) {
    const baseMatch = (() => {
      const s = entry.record.subject;
      if (s.type !== subject.type || s.id !== subject.id) return false;
      const recordVersion = "version" in s ? s.version : undefined;
      if (recordVersion !== undefined && subject.version === undefined) return false;
      if (
        subject.version !== undefined &&
        recordVersion !== undefined &&
        recordVersion !== subject.version
      ) {
        return false;
      }
      return true;
    })();
    if (!baseMatch) continue;
    if (entry.kind === "revocation") {
      state = "revoked";
      continue;
    }
    // GOV-004: a revocation for this subject always wins, even when a later
    // approval exists (order in the chain must not resurrect the subject).
    if (state === "revoked") continue;
    // GOV-003: approvals are bound to contentHash
    const approval = entry.record as ApprovalRecord;
    if (subject.contentHash === undefined || approval.subject.contentHash !== subject.contentHash) {
      continue;
    }
    // GOV-011: approvals are bound to manifestDigest when provided
    if (
      subject.manifestDigest !== undefined &&
      approval.subject.manifestDigest !== subject.manifestDigest
    ) {
      continue;
    }
    if (approval.decision === "rejected") {
      state = "none";
      continue;
    }
    if (approval.decision === "approved") {
      const expiresMs = Date.parse(approval.expiresAt);
      if (Number.isNaN(expiresMs) || expiresMs <= nowMs) continue;
      state = "approved";
    }
  }
  return state;
}

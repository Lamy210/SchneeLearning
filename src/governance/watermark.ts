import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteJson } from "../memory/git/atomic.js";
import { governanceScopeDir } from "../memory/git/paths.js";
import { type GovernanceWatermark, governanceWatermarkSchema } from "../shared/schemas.js";
import { type ChainEntry, loadGovernanceChain, verifyGovernanceChain } from "./chain.js";

const WATERMARK_FILE = "watermark.json";
const LOCAL_VERIFIED_TTL_MS = 7 * 86_400_000;

export type GovernanceTrustLevel = "anchored" | "local-verified" | "unverified" | "rollback";

export interface GovernanceTrust {
  level: GovernanceTrustLevel;
  detail?: string;
}

export function governanceWatermarkPath(cwd: string, scopeKey: string): string {
  return join(governanceScopeDir(cwd, scopeKey), WATERMARK_FILE);
}

export function readGovernanceWatermark(cwd: string, scopeKey: string): GovernanceWatermark | null {
  const path = governanceWatermarkPath(cwd, scopeKey);
  if (!existsSync(path)) return null;
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const parsed = governanceWatermarkSchema.parse(raw);
  if (parsed.scopeKey !== scopeKey) {
    throw new Error(`watermark scopeKey mismatch: ${parsed.scopeKey} vs ${scopeKey}`);
  }
  return parsed;
}

export function chainHeadSnapshot(entries: readonly ChainEntry[]): {
  chainHeadHash: string | null;
  chainPosition: number;
} {
  const tail = entries.at(-1);
  if (!tail) return { chainHeadHash: null, chainPosition: -1 };
  return { chainHeadHash: tail.record.hash, chainPosition: tail.record.chainPosition };
}

/** True when the on-disk chain is behind or diverges from the saved watermark (GOV-010). */
export function detectChainRollback(
  entries: readonly ChainEntry[],
  watermark: GovernanceWatermark,
): boolean {
  if (watermark.chainPosition < 0) return false;
  const atPosition = entries.find(
    (entry) => entry.record.chainPosition === watermark.chainPosition,
  );
  if (!atPosition) return true;
  return atPosition.record.hash !== watermark.chainHeadHash;
}

export function buildGovernanceWatermark(
  scopeKey: string,
  entries: readonly ChainEntry[],
  options: {
    now?: string;
    source?: GovernanceWatermark["source"];
    trust?: GovernanceWatermark["trust"];
  } = {},
): GovernanceWatermark {
  const head = chainHeadSnapshot(entries);
  if (head.chainHeadHash === null) {
    throw new Error("cannot build watermark for empty governance chain");
  }
  const now = options.now ?? new Date().toISOString();
  return governanceWatermarkSchema.parse({
    schemaVersion: 1,
    scopeKey,
    chainHeadHash: head.chainHeadHash,
    chainPosition: head.chainPosition,
    verifiedAt: now,
    subjectHeads: {},
    source: options.source ?? "local",
    trust: options.trust ?? "local-verified",
  });
}

export function writeGovernanceWatermark(cwd: string, watermark: GovernanceWatermark): void {
  atomicWriteJson(governanceWatermarkPath(cwd, watermark.scopeKey), watermark);
}

/**
 * Fail-closed trust evaluation for sync/search. Rollback always quarantines active
 * knowledge; missing or stale watermarks with a non-empty chain are unverified.
 */
export function evaluateGovernanceTrust(
  cwd: string,
  scopeKey: string,
  options: { now?: () => Date } = {},
): GovernanceTrust {
  const entries = loadGovernanceChain(cwd, scopeKey);
  const verification = verifyGovernanceChain(cwd, scopeKey);
  if (!verification.ok) {
    return { level: "unverified", detail: `chain invalid: ${verification.errors.join("; ")}` };
  }

  const watermark = readGovernanceWatermark(cwd, scopeKey);
  if (watermark) {
    if (detectChainRollback(entries, watermark)) {
      return { level: "rollback", detail: "governance chain behind watermark" };
    }
    const nowMs = (options.now ?? (() => new Date()))().getTime();
    const verifiedMs = Date.parse(watermark.verifiedAt);
    if (watermark.trust === "anchored") {
      return { level: "anchored" };
    }
    if (Number.isNaN(verifiedMs) || nowMs - verifiedMs > LOCAL_VERIFIED_TTL_MS) {
      return { level: "unverified", detail: "watermark TTL expired" };
    }
    return { level: "local-verified" };
  }

  if (entries.length > 0) {
    return { level: "unverified", detail: "approvals exist but no GovernanceWatermark" };
  }
  return { level: "local-verified", detail: "empty governance chain" };
}

/** Advances the watermark to the verified chain head (operator confirmation). */
export function advanceGovernanceWatermark(cwd: string, scopeKey: string): GovernanceWatermark {
  const verification = verifyGovernanceChain(cwd, scopeKey);
  if (!verification.ok) {
    throw new Error(`governance chain invalid: ${verification.errors.join("; ")}`);
  }
  const entries = loadGovernanceChain(cwd, scopeKey);
  const watermark = buildGovernanceWatermark(scopeKey, entries);
  writeGovernanceWatermark(cwd, watermark);
  return watermark;
}

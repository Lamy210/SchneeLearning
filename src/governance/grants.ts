import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteJson } from "../memory/git/atomic.js";
import { governanceScopeDir, grantRecordPath } from "../memory/git/paths.js";
import type { ScopeGrant } from "../shared/schemas.js";
import { type AppendRecordOptions, appendRevocationRecord } from "./chain.js";

export interface RevokeGrantInput {
  cwd: string;
  scopeKey: string;
  grantId: string;
  reasonCode: "incorrect" | "obsolete" | "security" | "user-request" | "policy" | "superseded";
  revokedBy: { type: "human" | "agent" | "policy"; id: string; principalId: string };
  options?: AppendRecordOptions;
}

/**
 * Revokes a single grant by setting `revokedAt` and appending a revocation
 * record to the governance chain.
 *
 * If the grant file does not exist or is already revoked, this is a no-op
 * (idempotent).
 */
export function revokeGrant(input: RevokeGrantInput): boolean {
  const path = grantRecordPath(input.cwd, input.scopeKey, input.grantId);
  if (!existsSync(path)) return false;

  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  if (typeof raw.revokedAt === "string") return false; // already revoked

  const now = new Date().toISOString();
  const updated: ScopeGrant = { ...(raw as ScopeGrant), revokedAt: now };
  atomicWriteJson(path, updated);

  // contentHash of the grant at the time of revocation (excluding revokedAt)
  // We use the original contentHash stored in the grant record.
  const contentHash = typeof raw.contentHash === "string" ? raw.contentHash : "";

  appendRevocationRecord(
    input.cwd,
    {
      schemaVersion: 1,
      scopeKey: input.scopeKey,
      subject: {
        type: "scope-grant",
        id: input.grantId,
        version: typeof raw.version === "number" ? raw.version : 1,
        contentHash,
      },
      reasonCode: input.reasonCode,
      reason: `grant ${input.grantId} revoked`,
      revokedBy: input.revokedBy,
      createdAt: now,
    },
    input.options ?? {},
  );

  return true;
}

export interface RevokePrincipalGrantsInput {
  cwd: string;
  scopeKey: string;
  principalId: string;
  reasonCode: RevokeGrantInput["reasonCode"];
  revokedBy: RevokeGrantInput["revokedBy"];
  options?: AppendRecordOptions;
}

/**
 * Revokes all grants issued to a specific principal. Used when a broker key
 * is compromised or a principal is decommissioned.
 *
 * Returns the number of grants actually revoked (excluding already-revoked
 * or missing grants).
 */
export function revokePrincipalGrants(input: RevokePrincipalGrantsInput): number {
  const govDir = governanceScopeDir(input.cwd, input.scopeKey);
  const grantsDir = join(govDir, "grants");
  if (!existsSync(grantsDir)) return 0;

  const files = readdirSync(grantsDir).filter((f) => f.startsWith("sg_") && f.endsWith(".json"));

  let count = 0;
  for (const file of files) {
    const grantId = file.replace(/\.json$/, "");
    const path = join(grantsDir, file);
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      if (raw.granteePrincipalId !== input.principalId) continue;

      const revoked = revokeGrant({
        cwd: input.cwd,
        scopeKey: input.scopeKey,
        grantId,
        reasonCode: input.reasonCode,
        revokedBy: input.revokedBy,
        ...(input.options !== undefined && { options: input.options }),
      });
      if (revoked) count++;
    } catch {
      // Skip unreadable grant files; sync/doctor will report them.
    }
  }

  return count;
}

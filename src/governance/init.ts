import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteJson } from "../memory/git/atomic.js";
import { grantRecordPath, principalRecordPath } from "../memory/git/paths.js";
import { contentHash } from "../shared/hash.js";
import { generateUlid } from "../shared/id.js";
import type { ScopeGrant } from "../shared/schemas.js";
import { governanceWatermarkSchema } from "../shared/schemas.js";
import { writeGovernanceWatermark } from "./watermark.js";

export interface InitGovernanceOptions {
  cwd: string;
  scopeKey: string;
  /** Override for deterministic testing. */
  now?: () => Date;
}

export interface InitGovernanceResult {
  principalId: string;
  grantId: string;
  created: boolean;
}

/**
 * Creates a local operator principal and a narrowly scoped ingest grant.
 * Idempotent: skips if the principal file already exists (GOV-015 "First run").
 *
 * Security boundary (data-contracts §2.1/§2.2): this principal is NOT evidence of
 * human presence. The OS session cannot distinguish a human from an agent running
 * under the same uid, so it is issued as `service` and carries no approve action.
 * R2 human confirmation must come from the ApprovalBroker (task 7.2).
 */
export function initLocalGovernance(options: InitGovernanceOptions): InitGovernanceResult {
  const { cwd, scopeKey } = options;
  const now = options.now ?? (() => new Date());

  // Derive a stable principal id from scopeKey to ensure idempotency across reruns.
  const principalId = `pr_local_${contentHash(scopeKey).slice(0, 12)}`;
  const pPath = principalRecordPath(cwd, scopeKey, principalId);

  if (existsSync(pPath)) {
    // Already initialized. Read existing grant id from the grant directory.
    const grantsDir = join(pPath, "..", "grants");
    if (existsSync(grantsDir)) {
      const files = readdirSync(grantsDir) as string[];
      const grantFile = files.find((f: string) => f.startsWith("sg_") && f.endsWith(".json"));
      if (grantFile) {
        return { principalId, grantId: grantFile.replace(".json", ""), created: false };
      }
    }
    return { principalId, grantId: "", created: false };
  }

  const principal = {
    schemaVersion: 1 as const,
    id: principalId,
    type: "service" as const,
    displayName: "Local Operator",
    orgIds: [scopeKey.split("__")[0] ?? ""],
    roles: ["owner"],
    authorizedScopes: [],
  };

  mkdirSync(join(pPath, ".."), { recursive: true });
  atomicWriteJson(pPath, principal);

  // Narrow ingest grant: write-only within this repository scope.
  const grantId = `sg_${generateUlid()}`;
  const grantBody: Omit<ScopeGrant, "contentHash"> = {
    schemaVersion: 1,
    id: grantId,
    granteePrincipalId: principalId,
    scope: {
      level: "repository",
      orgId: scopeKey.split("__")[0] ?? "",
      repoId: scopeKey.split("__")[1] ?? "",
    },
    actions: ["write"],
    version: 1,
    approvalEpoch: 0,
    grantedBy: principalId,
    grantedAt: now().toISOString(),
  };
  const grant: ScopeGrant = { ...grantBody, contentHash: contentHash(grantBody) } as ScopeGrant;
  atomicWriteJson(grantRecordPath(cwd, scopeKey, grantId), grant);

  // Initial watermark: empty chain → local-verified (GOV-010 allows this when no approvals exist).
  const watermark = governanceWatermarkSchema.parse({
    schemaVersion: 1,
    scopeKey,
    chainHeadHash: "0".repeat(64),
    chainPosition: -1,
    verifiedAt: now().toISOString(),
    subjectHeads: {},
    source: "local",
    trust: "local-verified",
  });
  writeGovernanceWatermark(cwd, watermark);

  return { principalId, grantId, created: true };
}

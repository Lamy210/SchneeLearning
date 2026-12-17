import { canonicalJson, sha256 } from "../shared/hash.js";

export type SkillStatus =
  | "captured"
  | "candidate"
  | "validating"
  | "pending_review"
  | "pending_approval"
  | "active"
  | "quarantined"
  | "superseded"
  | "deprecated"
  | "revoked"
  | "rejected"
  | "archived";

export interface SkillFile {
  path: string;
  sha256: string;
  mode: number;
}

export interface SkillHistoryEntry {
  at: string;
  from?: SkillStatus;
  to: SkillStatus;
  version: number;
  contentHash: string;
  actor: { type: "system" | "agent" | "human" | "security"; id: string };
  reason: string;
}

/** One immutable skill version (docs/specifications/data-contracts.md §8). */
export interface SkillVersionRecord {
  id: string;
  lineageId: string;
  name: string;
  version: number;
  status: SkillStatus;
  statusVersion: number;
  approvalEpoch: number;
  contentHash: string;
  manifestDigest: string;
  classification: "D0" | "D1" | "D2";
  risk: "R0" | "R1" | "R2";
  capabilities: string[];
  scopeKey: string;
  appliesWhen: string[];
  notAppliesWhen: string[];
  requires: string[];
  conflictsWith: string[];
  generatedByPrincipalId: string;
  lastReviewerId?: string;
  history: SkillHistoryEntry[];
}

/** A recorded approval bound to a manifest digest and epoch. */
export interface ApprovalBinding {
  approvalId: string;
  manifestDigest: string;
  approvalEpoch: number;
  expiresAt: string;
  approverPrincipalId: string;
  approverRole: string;
  humanProofId?: string;
}

/** Skill artifact identity: Merkle-like root over sorted (path, sha256, mode). */
export function computeArtifactDigest(files: readonly SkillFile[]): string {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  return sha256(sorted.map((file) => `${file.path}\0${file.sha256}\0${file.mode}`).join("\n"));
}

export interface ManifestGovernance {
  scopeKey: string;
  classification: "D0" | "D1" | "D2";
  risk: "R0" | "R1" | "R2";
  capabilities: string[];
  appliesWhen: string[];
  notAppliesWhen: string[];
  requires: string[];
  conflictsWith: string[];
  sandboxProfile?: string;
  revocationRefs: { id: string; hash: string }[];
}

/**
 * Approval identity: artifact digest + governance fields.
 * `version` is deliberately excluded (it is metadata, not content).
 */
export function computeManifestDigest(
  artifactDigest: string,
  governance: ManifestGovernance,
  lineageId?: string,
): string {
  return sha256(
    canonicalJson({
      artifactDigest,
      ...(lineageId ? { lineageId } : {}),
      governance: {
        scopeKey: governance.scopeKey,
        classification: governance.classification,
        risk: governance.risk,
        capabilities: [...governance.capabilities].sort(),
        appliesWhen: [...governance.appliesWhen].sort(),
        notAppliesWhen: [...governance.notAppliesWhen].sort(),
        requires: [...governance.requires].sort(),
        conflictsWith: [...governance.conflictsWith].sort(),
        ...(governance.sandboxProfile ? { sandboxProfile: governance.sandboxProfile } : {}),
        revocationRefs: [...governance.revocationRefs].sort((a, b) => a.id.localeCompare(b.id)),
      },
    }),
  );
}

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
  actor: { type: "system" | "agent" | "human" | "security" | "policy"; id: string };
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
  subjectId: string;
  subjectVersion: number;
  contentHash: string;
  manifestDigest: string;
  approvalEpoch: number;
  risk: "R0" | "R1" | "R2";
  expiresAt: string;
  approverPrincipalId: string;
  approverRole: string;
  humanProofId?: string;
}

/**
 * Why an approval does not bind this record, or undefined when it does.
 * Every field is compared, and an unparsable expiry fails closed.
 */
export function approvalBindingMismatch(
  record: Pick<
    SkillVersionRecord,
    "id" | "version" | "contentHash" | "manifestDigest" | "approvalEpoch" | "risk"
  >,
  approval: ApprovalBinding,
  nowMs: number,
): string | undefined {
  if (approval.subjectId !== record.id) return "approval subject";
  if (approval.subjectVersion !== record.version) return "approval version";
  if (approval.contentHash !== record.contentHash) return "approval content";
  if (approval.manifestDigest !== record.manifestDigest) return "approval manifest";
  if (approval.approvalEpoch !== record.approvalEpoch) return "approval epoch";
  if (approval.risk !== record.risk) return "approval risk";
  const expiry = Date.parse(approval.expiresAt);
  // An unparsable expiry or clock fails closed as expired.
  if (Number.isNaN(nowMs) || Number.isNaN(expiry) || expiry <= nowMs) return "approval expired";
  return undefined;
}

function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function artifactEntries(files: readonly SkillFile[]): string {
  const sorted = [...files].sort((a, b) => compareCodePoints(a.path, b.path));
  return sorted
    .map((file) => `${file.path.length}:${file.path}\0${file.sha256}\0${file.mode}`)
    .join("\n");
}

/** Skill artifact identity: root over sorted (path, sha256, mode) plus the lineage. */
export function computeArtifactDigest(files: readonly SkillFile[], lineageId: string): string {
  return sha256(`${lineageId}\n${artifactEntries(files)}`);
}

/**
 * Content identity of an artifact (SKILL.md + referenced files): the hash of
 * their canonical bytes as sorted (path, sha256, mode), without the lineage
 * (data-contracts: contentHash = 成果物ファイルの正準バイトのハッシュ).
 */
export function computeContentHash(files: readonly SkillFile[]): string {
  return sha256(artifactEntries(files));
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
  lineageId: string,
): string {
  return sha256(
    canonicalJson({
      artifactDigest,
      lineageId,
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
        revocationRefs: [
          ...new Map(
            governance.revocationRefs.map((ref) => [`${ref.id}:${ref.hash}`, ref]),
          ).values(),
        ].sort((a, b) => compareCodePoints(`${a.id}:${a.hash}`, `${b.id}:${b.hash}`)),
      },
    }),
  );
}

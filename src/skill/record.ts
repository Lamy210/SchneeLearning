import { z } from "zod";
import { canonicalJson, sha256 } from "../shared/hash.js";

/**
 * Skill ids name directories (`<target>/<id>/SKILL.md`), so they must stay
 * separator-free. The canonical form is sk_<ULID> (data-contracts §8); this
 * schema is the minimum every path-building caller can rely on.
 */
export const skillIdSchema = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "skill ids cannot contain path separators");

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

/** Code point order (not UTF-16 code units), so other languages can reproduce it. */
function compareCodePoints(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index]?.codePointAt(0) ?? 0) - (right[index]?.codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

const utf8 = new TextEncoder();

function artifactEntries(files: readonly SkillFile[]): string {
  const sorted = [...files].sort(
    (a, b) =>
      compareCodePoints(a.path, b.path) || compareCodePoints(a.sha256, b.sha256) || a.mode - b.mode,
  );
  return sorted
    .map(
      (file) =>
        // UTF-8 byte length, matching how the string is hashed.
        `${utf8.encode(file.path).length}:${file.path}\0${file.sha256}\0${file.mode}`,
    )
    .join("\n");
}

/** Skill artifact identity: root over sorted (path, sha256, mode) plus the lineage. */
export function computeArtifactDigest(files: readonly SkillFile[], lineageId: string): string {
  return sha256(`${lineageId}\n${artifactEntries(files)}`);
}

/**
 * Content identity of an artifact (SKILL.md + referenced files): the hash of
 * its canonical manifest - sorted (path, sha256, mode), UTF-8 byte-length
 * prefixed - without the lineage (data-contracts: contentHash = 成果物ファイルの
 * 正準バイトのハッシュ). `mode` is part of the manifest, as in artifactDigest.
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

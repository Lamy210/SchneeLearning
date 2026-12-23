import { type CapabilityGrant, canExecute } from "./grants.js";
import {
  type ApprovalBinding,
  approvalBindingMismatch,
  computeContentHash,
  type SkillFile,
  type SkillVersionRecord,
} from "./record.js";

/** What the client received when the skill was exported or last verified. */
export interface DeliveredSkill {
  id: string;
  version: number;
  contentHash: string;
  manifestDigest: string;
  approvalEpoch: number;
}

/** Registry state read fresh immediately before loading or executing. */
export interface CurrentSkillState {
  record: SkillVersionRecord;
  approval: ApprovalBinding | undefined;
}

export interface RevalidateSkillOptions {
  /** The identity the caller is about to load or execute. */
  delivered: DeliveredSkill;
  /** Fresh read; undefined means the skill is gone and the load fails closed. */
  current: CurrentSkillState | undefined;
  /** Resolved authority check (principal grants); must be explicit. */
  isAuthorized: (record: SkillVersionRecord) => boolean;
  /**
   * Latest governance-chain decision for the subject
   * (`subjectGovernanceState`). A revocation blocks even when the record still
   * looks active, because an `rv_` entry does not rewrite the record. "none"
   * means no chain decision, so the registry approval governs; callers pass
   * this fresh at each stage.
   */
  governanceState?: "approved" | "revoked" | "none";
  /**
   * The delivered artifact files (path, sha256 of the bytes, mode), the input
   * of `record.contentHash`, or undefined when they cannot be read (which
   * blocks: an unverified artifact must not execute).
   */
  artifactFiles: readonly SkillFile[] | undefined;
  /**
   * Capabilities the execution would use. When present, every requested
   * capability must be explicitly granted to the executing principal
   * (SKILL-INV-12); when absent the caller is responsible for that check.
   */
  execution?:
    | {
        principalId: string;
        requested: readonly string[];
        grants: readonly CapabilityGrant[];
        isGrantorAuthorized: (grant: CapabilityGrant) => boolean;
      }
    | undefined;
  now?: string;
}

export interface RevalidationResult {
  /** Invariant: ok is true exactly when reasons is empty. */
  ok: boolean;
  reasons: string[];
}

/**
 * Re-checks validity, approval binding, governance and authority right before
 * a managed load and again right before execution (SKL-012). The caller
 * supplies a fresh registry read and governance state for each stage;
 * anything unavailable, changed or unparsable blocks the action. Supersession
 * is visible through the record status (atomic replacement), and the approval
 * binding reports its first failing field.
 */
export function revalidateExecutableSkill(options: RevalidateSkillOptions): RevalidationResult {
  const current = options.current;
  if (!current) return { ok: false, reasons: ["skill is no longer in the registry"] };
  const { record, approval } = current;
  const reasons: string[] = [];

  const nowMs = options.now === undefined ? Date.now() : Date.parse(options.now);
  if (Number.isNaN(nowMs)) reasons.push("invalid clock");

  if (record.id !== options.delivered.id) reasons.push("skill id changed");
  if (record.status !== "active") reasons.push(`status ${record.status}`);
  if (record.version !== options.delivered.version) reasons.push("version changed since delivery");
  if (record.contentHash !== options.delivered.contentHash) {
    reasons.push("content changed since delivery");
  }
  if (record.manifestDigest !== options.delivered.manifestDigest) {
    reasons.push("manifest changed since delivery");
  }
  if (record.approvalEpoch !== options.delivered.approvalEpoch) {
    reasons.push("approval epoch changed");
  }
  if (options.governanceState === "revoked") reasons.push("revoked by governance");
  if (options.artifactFiles === undefined) {
    reasons.push("artifact unavailable");
  } else if (computeContentHash(options.artifactFiles) !== record.contentHash) {
    reasons.push("artifact on disk does not match the approved content");
  }
  if (!approval) {
    reasons.push("missing approval");
  } else {
    // Activation validated the R2-only guards (human proof, approver/generator
    // separation); this stage re-checks the binding, not those rules.
    const mismatch = approvalBindingMismatch(record, approval, nowMs);
    if (mismatch) reasons.push(mismatch);
  }
  if (options.execution) {
    const { principalId, requested, grants, isGrantorAuthorized } = options.execution;
    const capability = canExecute(record, grants, requested, principalId, {
      now: new Date(nowMs),
      isGrantorAuthorized,
    });
    reasons.push(...capability.reasons);
  }
  if (!options.isAuthorized(record)) reasons.push("unauthorized");

  return reasons.length === 0 ? { ok: true, reasons } : { ok: false, reasons };
}

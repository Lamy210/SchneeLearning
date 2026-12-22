import {
  type ApprovalBinding,
  approvalBindingMismatch,
  type SkillVersionRecord,
} from "./record.js";

/** What the client received when the skill was exported or last verified. */
export interface DeliveredSkill {
  id: string;
  version: number;
  contentHash: string;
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
  /** Hash of the artifact on disk, when it can be read. */
  artifactHash?: string;
  now?: string;
}

export interface RevalidationResult {
  ok: boolean;
  reasons: string[];
}

/**
 * Re-checks validity, approval binding and authority right before a managed
 * load and again right before execution (SKL-012). The caller supplies a fresh
 * registry read for each stage; anything unavailable, changed or unparsable is
 * reported and blocks the action.
 */
export function revalidateExecutableSkill(options: RevalidateSkillOptions): RevalidationResult {
  const current = options.current;
  if (!current) return { ok: false, reasons: ["skill is no longer in the registry"] };
  const nowMs = Date.parse(options.now ?? new Date().toISOString());
  const { record, approval } = current;
  const reasons: string[] = [];

  if (record.id !== options.delivered.id) reasons.push("skill id changed");
  if (record.status !== "active") reasons.push(`status ${record.status}`);
  if (record.version !== options.delivered.version) reasons.push("version changed since delivery");
  if (record.contentHash !== options.delivered.contentHash) {
    reasons.push("content changed since delivery");
  }
  if (record.approvalEpoch !== options.delivered.approvalEpoch) {
    reasons.push("approval epoch changed");
  }
  if (options.artifactHash !== undefined && options.artifactHash !== record.contentHash) {
    reasons.push("artifact on disk does not match the approved content");
  }
  if (!approval) {
    reasons.push("missing approval");
  } else {
    const mismatch = approvalBindingMismatch(record, approval, nowMs);
    if (mismatch) reasons.push(mismatch);
  }
  if (!options.isAuthorized(record)) reasons.push("unauthorized");

  return { ok: reasons.length === 0, reasons };
}

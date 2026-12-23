import { canonicalJson, sha256 } from "../shared/hash.js";
import type { ApprovalBinding } from "./record.js";

export type SkillRisk = "R0" | "R1" | "R2";

/** The record identity an approval is bound to. */
export interface ApprovalTarget {
  subjectId: string;
  subjectVersion: number;
  contentHash: string;
  manifestDigest: string;
  approvalEpoch: number;
  risk: SkillRisk;
}

export interface ApprovalDecision {
  approvalId: string;
  target: ApprovalTarget;
  requiredApproverRole: string;
  approverPrincipalId: string;
  decision: "approved" | "rejected";
  decidedAt: string;
  expiresAt: string;
}

export interface ApprovalKeyInput {
  manifestDigest: string;
  approvalEpoch: number;
  risk: SkillRisk;
  requiredApproverRole: string;
}

/**
 * SKILL-050: approvals are unique per
 * (manifestDigest, approvalEpoch, risk, requiredApproverRole), so a repeated
 * request for the same subject content is suppressed.
 */
export function approvalKey(input: ApprovalKeyInput): string {
  return sha256(
    canonicalJson({
      manifestDigest: input.manifestDigest,
      approvalEpoch: input.approvalEpoch,
      risk: input.risk,
      requiredApproverRole: input.requiredApproverRole,
    }),
  );
}

export type ApprovalState = "approved" | "rejected" | "conflict" | "expired" | "revoked";

export interface ApprovalResolution {
  key: string;
  state: ApprovalState;
  /** Set only for approved/rejected: the decision that may be acted on. */
  record?: ApprovalDecision;
  /** Every recorded decision for the key, for audit. */
  decisions: ApprovalDecision[];
  /** A conflict or revocation needs a human; nothing is reused meanwhile. */
  requiresHumanReview: boolean;
}

function isExpired(decision: ApprovalDecision, nowMs: number): boolean {
  const expiresAt = Date.parse(decision.expiresAt);
  return Number.isNaN(expiresAt) || expiresAt <= nowMs;
}

function byExpiryDescending(left: ApprovalDecision, right: ApprovalDecision): number {
  const leftExpiry = Date.parse(left.expiresAt);
  const rightExpiry = Date.parse(right.expiresAt);
  if (leftExpiry !== rightExpiry) return rightExpiry - leftExpiry;
  return left.approvalId < right.approvalId ? -1 : left.approvalId > right.approvalId ? 1 : 0;
}

/**
 * Approval bookkeeping for skills (SKILL-050..053): one key per approval
 * identity, idempotent recording, reuse of still-valid approvals across
 * sessions and clients, and an explicit state where conflicting decisions are
 * never reused. Persistence is the caller's job; this class is the canonical
 * resolver.
 */
export class ApprovalRegistry {
  private readonly decisions = new Map<string, ApprovalDecision[]>();
  private readonly revoked = new Set<string>();

  keyOf(decision: ApprovalDecision): string {
    return approvalKey({
      manifestDigest: decision.target.manifestDigest,
      approvalEpoch: decision.target.approvalEpoch,
      risk: decision.target.risk,
      requiredApproverRole: decision.requiredApproverRole,
    });
  }

  /**
   * SKILL-052: records a decision once. Re-sending the same request returns
   * the existing record; reusing an approval id with different content is an
   * error rather than an overwrite.
   */
  record(decision: ApprovalDecision): { created: boolean; resolution: ApprovalResolution } {
    const key = this.keyOf(decision);
    const list = this.decisions.get(key) ?? [];
    const existing = list.find((entry) => entry.approvalId === decision.approvalId);
    if (existing) {
      if (canonicalJson(existing) !== canonicalJson(decision)) {
        throw new Error(
          `approval ${decision.approvalId} was already recorded with different content`,
        );
      }
      return { created: false, resolution: this.resolve(key) };
    }
    list.push(decision);
    this.decisions.set(key, list);
    return { created: true, resolution: this.resolve(key) };
  }

  /** SKILL-051: an unexpired, unambiguous approval that may be reused. */
  reusable(key: string, now: Date = new Date()): ApprovalDecision | undefined {
    const resolution = this.resolve(key, now);
    return resolution.state === "approved" ? resolution.record : undefined;
  }

  /** SKILL-053: explicit state; ambiguity is a conflict that needs a human. */
  resolve(key: string, now: Date = new Date()): ApprovalResolution {
    const decisions = [...(this.decisions.get(key) ?? [])];
    if (this.revoked.has(key)) {
      return { key, state: "revoked", decisions, requiresHumanReview: true };
    }
    const nowMs = now.getTime();
    const live = decisions.filter((decision) => !isExpired(decision, nowMs));
    if (live.length === 0) return { key, state: "expired", decisions, requiresHumanReview: false };
    const approved = live
      .filter((decision) => decision.decision === "approved")
      .sort(byExpiryDescending);
    const rejected = live
      .filter((decision) => decision.decision === "rejected")
      .sort(byExpiryDescending);
    if (approved.length > 0 && rejected.length > 0) {
      return { key, state: "conflict", decisions, requiresHumanReview: true };
    }
    const [record] = approved.length > 0 ? approved : rejected;
    return {
      key,
      state: approved.length > 0 ? "approved" : "rejected",
      ...(record ? { record } : {}),
      decisions,
      requiresHumanReview: false,
    };
  }

  /** SKILL-053: revocation outranks every recorded approval. */
  revoke(key: string): void {
    this.revoked.add(key);
  }
}

/** Converts a reusable approval into the binding the lifecycle validates. */
export function toApprovalBinding(decision: ApprovalDecision): ApprovalBinding {
  return {
    approvalId: decision.approvalId,
    subjectId: decision.target.subjectId,
    subjectVersion: decision.target.subjectVersion,
    contentHash: decision.target.contentHash,
    manifestDigest: decision.target.manifestDigest,
    approvalEpoch: decision.target.approvalEpoch,
    risk: decision.target.risk,
    expiresAt: decision.expiresAt,
    approverPrincipalId: decision.approverPrincipalId,
    approverRole: decision.requiredApproverRole,
  };
}

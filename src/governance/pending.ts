import type { ApprovalRecord } from "../shared/schemas.js";
import { loadGovernanceChain, verifyGovernanceChain } from "./chain.js";

/** A knowledge record approved in the governance chain but missing from the Git store. */
export interface ApprovedUnapplied {
  id: string;
  version: number;
  approvalId: string;
  scopeKey: string;
  contentHash: string;
}

/**
 * Lists approvals for knowledge subjects whose contentHash does not match any
 * existing knowledge record on disk (GOV-005 partial-write scenario).
 *
 * Fail-closed: returns [] when the governance chain is invalid.
 * Revocations always win over later approvals (GOV-004).
 * Expired and rejected approvals are excluded.
 */
export function listApprovedUnapplied(
  cwd: string,
  scopeKey: string,
  existingContentHashes: ReadonlySet<string>,
  options: { now?: () => Date } = {},
): ApprovedUnapplied[] {
  const verification = verifyGovernanceChain(cwd, scopeKey);
  if (!verification.ok) return [];

  const entries = loadGovernanceChain(cwd, scopeKey);
  const nowMs = (options.now ?? (() => new Date()))().getTime();

  // Aggregate latest state per subject key (type + id + version).
  // Revocations always win regardless of chain order (GOV-004).
  const subjectStates = new Map<
    string,
    { state: "approved" | "revoked" | "none"; approval?: ApprovalRecord }
  >();

  for (const entry of entries) {
    const s = entry.record.subject;
    const key = `${s.type}:${s.id}:${"version" in s ? s.version : "*"}`;
    const current = subjectStates.get(key);

    if (entry.kind === "revocation") {
      subjectStates.set(key, { state: "revoked" });
      continue;
    }

    // GOV-004: once revoked, no later approval can resurrect.
    if (current?.state === "revoked") continue;

    const approval = entry.record as ApprovalRecord;
    if (approval.decision === "rejected") {
      subjectStates.set(key, { state: "none" });
      continue;
    }

    if (approval.decision === "approved") {
      const expiresMs = Date.parse(approval.expiresAt);
      if (Number.isNaN(expiresMs) || expiresMs <= nowMs) {
        // Expired — do not mark as approved.
        continue;
      }
      subjectStates.set(key, { state: "approved", approval });
    }
  }

  const unapplied: ApprovedUnapplied[] = [];
  for (const [, value] of subjectStates) {
    if (value.state !== "approved" || !value.approval) continue;
    const approval = value.approval;
    // Only check knowledge subjects for task 4.3.
    if (approval.subject.type !== "knowledge") continue;
    if (!existingContentHashes.has(approval.subject.contentHash)) {
      unapplied.push({
        id: approval.subject.id,
        version: approval.subject.version,
        approvalId: approval.id,
        scopeKey: approval.scopeKey,
        contentHash: approval.subject.contentHash,
      });
    }
  }

  return unapplied;
}

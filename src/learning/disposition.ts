import type { LearningCandidate } from "../shared/schemas.js";

export interface DispositionHistoryEntry {
  /** The disposition that was active before this change (undefined for the first entry). */
  previousDisposition?: LearningCandidate["disposition"];
  /** The new disposition being set. */
  disposition: LearningCandidate["disposition"];
  /** Optional reason for the disposition change. */
  reason?: string;
  /** Optional actor who made the decision. */
  actor?: string;
  /** ISO datetime when the change occurred. */
  changedAt: string;
}

/**
 * Records a disposition change on a learning candidate, appending to the
 * append-only disposition history in `extensions.dispositionHistory`.
 *
 * This satisfies LEARN-089: each candidate records processing outcomes and
 * reasons without deleting prior decisions.
 *
 * Returns a shallow copy of the candidate with updated `disposition`,
 * `dispositionReason`, and `extensions.dispositionHistory`. The original
 * candidate is not mutated.
 */
export function recordDisposition(
  candidate: LearningCandidate,
  newDisposition: LearningCandidate["disposition"],
  options: { reason?: string; actor?: string; now?: () => Date } = {},
): LearningCandidate {
  const now = options.now ?? (() => new Date());
  const changedAt = now().toISOString();

  const existingHistory = Array.isArray(
    (candidate.extensions as Record<string, unknown> | undefined)?.dispositionHistory,
  )
    ? ((candidate.extensions as Record<string, unknown>)
        .dispositionHistory as DispositionHistoryEntry[])
    : [];

  const entry: DispositionHistoryEntry = {
    disposition: newDisposition,
    changedAt,
  };

  // Only record previousDisposition if there is an actual prior state
  if (existingHistory.length > 0 || candidate.disposition !== newDisposition) {
    entry.previousDisposition = candidate.disposition;
  }

  if (options.reason !== undefined) {
    entry.reason = options.reason;
  }
  if (options.actor !== undefined) {
    entry.actor = options.actor;
  }

  const updatedExtensions = {
    ...(candidate.extensions ?? {}),
    dispositionHistory: [...existingHistory, entry],
  };

  return {
    ...candidate,
    disposition: newDisposition,
    dispositionReason: options.reason ?? candidate.dispositionReason,
    updatedAt: changedAt,
    extensions: updatedExtensions,
  };
}

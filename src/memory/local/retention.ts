import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "./db.js";

export interface RetentionPolicy {
  /** Days events are kept at all. */
  eventsDays: number;
  /** Days raw session payloads are kept before they are cleared. */
  rawSessionDays: number;
}

export interface PurgeResult {
  deletedEvents: number;
  clearedPayloads: number;
  keptForJobs: number;
  dryRun: boolean;
  cutoffs: { events: string; rawSessions: string };
}

const DAY_MS = 24 * 60 * 60 * 1000;

const PROTECTED =
  "SELECT json_extract(payload, '$.eventKey') FROM jobs WHERE state IN ('pending','leased','running') AND json_extract(payload, '$.eventKey') IS NOT NULL";

/**
 * Applies the configured retention: raw payloads of older events are
 * cleared, then events past the retention window are deleted. Events still
 * referenced by non-terminal jobs are kept (a job must not lose its anchor).
 */
export function purgeRetention(
  db: DatabaseSync,
  policy: RetentionPolicy,
  options: { now?: Date; dryRun?: boolean; before?: Date } = {},
): PurgeResult {
  const now = options.now ?? new Date();
  if (options.before && Number.isNaN(options.before.getTime())) {
    throw new Error("invalid --before date");
  }
  const eventsCutoff = (
    options.before ?? new Date(now.getTime() - policy.eventsDays * DAY_MS)
  ).toISOString();
  // --before overrides only the deletion cutoff; raw payloads still follow the
  // configured raw-session window.
  const rawCutoff = new Date(now.getTime() - policy.rawSessionDays * DAY_MS).toISOString();
  const dryRun = options.dryRun ?? false;

  const clearSql = `SELECT COUNT(*) AS n FROM events WHERE recorded_at < ? AND recorded_at >= ? AND event_key NOT IN (${PROTECTED})`;
  const deleteSql = `SELECT COUNT(*) AS n FROM events WHERE recorded_at < ? AND event_key NOT IN (${PROTECTED})`;
  const protectedSql = `SELECT COUNT(*) AS n FROM events WHERE recorded_at < ? AND event_key IN (${PROTECTED})`;

  if (dryRun) {
    return {
      deletedEvents: (db.prepare(deleteSql).get(eventsCutoff) as { n: number }).n,
      clearedPayloads: (db.prepare(clearSql).get(rawCutoff, eventsCutoff) as { n: number }).n,
      keptForJobs: (db.prepare(protectedSql).get(eventsCutoff) as { n: number }).n,
      dryRun,
      cutoffs: { events: eventsCutoff, rawSessions: rawCutoff },
    };
  }

  return withTransaction(db, () => {
    const cleared = db
      .prepare(
        `UPDATE events SET payload = '{"purged":true}' WHERE recorded_at < ? AND recorded_at >= ? AND event_key NOT IN (${PROTECTED})`,
      )
      .run(rawCutoff, eventsCutoff);
    const deleted = db
      .prepare(`DELETE FROM events WHERE recorded_at < ? AND event_key NOT IN (${PROTECTED})`)
      .run(eventsCutoff);
    const kept = db
      .prepare(
        `SELECT COUNT(*) AS n FROM events WHERE recorded_at < ? AND event_key IN (${PROTECTED})`,
      )
      .get(eventsCutoff) as { n: number };
    return {
      deletedEvents: Number(deleted.changes),
      clearedPayloads: Number(cleared.changes),
      keptForJobs: Number(kept.n),
      dryRun,
      cutoffs: { events: eventsCutoff, rawSessions: rawCutoff },
    };
  });
}

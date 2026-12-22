import type { DatabaseSync } from "node:sqlite";
import { newId } from "../../shared/ids.js";
import { withTransaction } from "./db.js";

export interface EnqueueJobInput {
  type: string;
  idempotencyKey: string;
  payload: unknown;
  priority?: number;
  availableAt?: string;
  maxAttempts?: number;
}

export interface LeasedJob {
  id: string;
  type: string;
  payload: unknown;
  attempts: number;
  fencingToken: number;
}

interface JobRow {
  id: string;
  type: string;
  payload: string;
  state: string;
  attempts: number;
  max_attempts: number;
  lease_fencing_token: number;
}

/**
 * Inserts a job once per idempotency key. A terminal row (including a canceled
 * one) keeps its key: the call returns the existing id with created=false and
 * does not resurrect it - retrying after cancellation needs a new key.
 */
export function enqueueJob(
  db: DatabaseSync,
  input: EnqueueJobInput,
): { id: string; created: boolean } {
  const existing = db
    .prepare("SELECT id FROM jobs WHERE idempotency_key = ?")
    .get(input.idempotencyKey) as { id: string } | undefined;
  if (existing) return { id: existing.id, created: false };

  const id = newId("jz");
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO jobs (id, type, idempotency_key, payload, state, priority, max_attempts, available_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`,
    )
    .run(
      id,
      input.type,
      input.idempotencyKey,
      JSON.stringify(input.payload),
      input.priority ?? 0,
      input.maxAttempts ?? 5,
      input.availableAt ?? now,
      now,
      now,
    );
  if (Number(result.changes) === 0) {
    const row = db
      .prepare("SELECT id FROM jobs WHERE idempotency_key = ?")
      .get(input.idempotencyKey) as {
      id: string;
    };
    return { id: row.id, created: false };
  }
  return { id, created: true };
}

export function leaseJob(
  db: DatabaseSync,
  owner: string,
  options: { now?: Date; leaseMs?: number } = {},
): LeasedJob | undefined {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + (options.leaseMs ?? 60_000)).toISOString();

  return withTransaction(db, () => {
    const row = db
      .prepare(
        `SELECT * FROM jobs
         WHERE state = 'pending' AND attempts < max_attempts AND available_at <= ?
         ORDER BY priority DESC, available_at ASC, id ASC LIMIT 1`,
      )
      .get(nowIso) as JobRow | undefined;
    if (!row) return undefined;
    const token = row.lease_fencing_token + 1;
    const result = db
      .prepare(
        `UPDATE jobs SET state = 'leased', lease_owner = ?, lease_expires_at = ?, lease_fencing_token = ?,
         attempts = attempts + 1, updated_at = ?
         WHERE id = ? AND state = 'pending' AND lease_fencing_token = ?`,
      )
      .run(owner, expiresAt, token, nowIso, row.id, row.lease_fencing_token);
    if (Number(result.changes) !== 1) return undefined;
    return {
      id: row.id,
      type: row.type,
      payload: JSON.parse(row.payload) as unknown,
      attempts: row.attempts + 1,
      fencingToken: token,
    };
  });
}

/** Extends the lease only for the current fencing token. */
export function heartbeatJob(
  db: DatabaseSync,
  job: LeasedJob,
  options: { now?: Date; leaseMs?: number } = {},
): boolean {
  const now = options.now ?? new Date();
  const expiresAt = new Date(now.getTime() + (options.leaseMs ?? 60_000)).toISOString();
  const result = db
    .prepare(
      `UPDATE jobs SET lease_expires_at = ?, updated_at = ?
       WHERE id = ? AND lease_fencing_token = ? AND state IN ('leased', 'running')`,
    )
    .run(expiresAt, now.toISOString(), job.id, job.fencingToken);
  return Number(result.changes) === 1;
}

/** Completes only for the current fencing token; stale workers are rejected. */
export function completeJob(db: DatabaseSync, job: LeasedJob): boolean {
  const result = db
    .prepare(
      `UPDATE jobs SET state = 'succeeded', updated_at = ?
       WHERE id = ? AND lease_fencing_token = ? AND state IN ('leased', 'running')`,
    )
    .run(new Date().toISOString(), job.id, job.fencingToken);
  return Number(result.changes) === 1;
}

/** Retries with backoff while attempts remain, otherwise moves to dead_letter. */
export function failJob(
  db: DatabaseSync,
  job: LeasedJob,
  error: string,
  options: { now?: Date; backoffMs?: number } = {},
): "pending" | "dead_letter" | "stale" {
  const now = options.now ?? new Date();
  return withTransaction(db, () => {
    const row = db
      .prepare(
        "SELECT attempts, max_attempts FROM jobs WHERE id = ? AND lease_fencing_token = ? AND state IN ('leased','running')",
      )
      .get(job.id, job.fencingToken) as { attempts: number; max_attempts: number } | undefined;
    if (!row) return "stale" as const;

    const exhausted = row.attempts >= row.max_attempts;
    const nextState = exhausted ? "dead_letter" : "pending";
    const backoff = Math.min(
      (options.backoffMs ?? 1000) * 2 ** Math.min(row.attempts, 20),
      86_400_000,
    );
    const availableAt = exhausted
      ? now.toISOString()
      : new Date(now.getTime() + backoff).toISOString();

    const result = db
      .prepare(
        `UPDATE jobs SET state = ?, available_at = ?, lease_owner = NULL, lease_expires_at = NULL,
         last_error = ?, updated_at = ? WHERE id = ? AND lease_fencing_token = ? AND state IN ('leased','running')`,
      )
      .run(nextState, availableAt, error, now.toISOString(), job.id, job.fencingToken);
    return Number(result.changes) === 1 ? nextState : ("stale" as const);
  });
}

export type CancelResult = "canceled" | "already-terminal" | "not-found";

/**
 * Cancels a queued or leased job (`JobState` "canceled"). The lease is cleared
 * and the fencing token advances, so a worker holding the old lease can
 * neither complete nor fail it, and later (jobId, token) side-effect checks
 * reject it too. Cancellation cannot interrupt code that is already running;
 * it only invalidates that worker's bookkeeping and fenced writes.
 */
export function cancelJob(
  db: DatabaseSync,
  id: string,
  options: { now?: Date } = {},
): CancelResult {
  const now = (options.now ?? new Date()).toISOString();
  const updated = db
    .prepare(
      `UPDATE jobs SET state = 'canceled', lease_owner = NULL, lease_expires_at = NULL,
         lease_fencing_token = lease_fencing_token + 1, updated_at = ?
       WHERE id = ? AND state IN ('pending','leased','running') RETURNING state`,
    )
    .get(now, id) as { state: string } | undefined;
  if (updated) return "canceled";
  const row = db.prepare("SELECT state FROM jobs WHERE id = ?").get(id) as
    | { state: string }
    | undefined;
  return row ? "already-terminal" : "not-found";
}

/** Returns expired leases to pending; the next lease gets a new fencing token. */
export function recoverExpiredJobs(db: DatabaseSync, now: Date = new Date()): number {
  const nowIso = now.toISOString();
  return withTransaction(db, () => {
    db.prepare(
      `UPDATE jobs SET state = 'dead_letter', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
       WHERE state IN ('leased','running') AND lease_expires_at < ? AND attempts >= max_attempts`,
    ).run(nowIso, nowIso);
    const result = db
      .prepare(
        `UPDATE jobs SET state = 'pending', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE state IN ('leased','running') AND lease_expires_at < ?`,
      )
      .run(nowIso, nowIso);
    return Number(result.changes);
  });
}

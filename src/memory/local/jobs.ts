import type { DatabaseSync } from "node:sqlite";
import { newId } from "../../shared/ids.js";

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
  db.prepare(
    `INSERT INTO jobs (id, type, idempotency_key, payload, state, priority, max_attempts, available_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
  ).run(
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

  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(
        `SELECT * FROM jobs
         WHERE state = 'pending' AND available_at <= ?
         ORDER BY priority DESC, available_at ASC, id ASC LIMIT 1`,
      )
      .get(nowIso) as JobRow | undefined;
    if (!row) {
      db.exec("COMMIT");
      return undefined;
    }
    const token = row.lease_fencing_token + 1;
    const result = db
      .prepare(
        `UPDATE jobs SET state = 'leased', lease_owner = ?, lease_expires_at = ?, lease_fencing_token = ?,
         attempts = attempts + 1, updated_at = ?
         WHERE id = ? AND state = 'pending' AND lease_fencing_token = ?`,
      )
      .run(owner, expiresAt, token, nowIso, row.id, row.lease_fencing_token);
    db.exec("COMMIT");
    if (Number(result.changes) !== 1) return undefined;
    return {
      id: row.id,
      type: row.type,
      payload: JSON.parse(row.payload) as unknown,
      attempts: row.attempts + 1,
      fencingToken: token,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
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
  const row = db
    .prepare(
      "SELECT attempts, max_attempts FROM jobs WHERE id = ? AND lease_fencing_token = ? AND state IN ('leased','running')",
    )
    .get(job.id, job.fencingToken) as { attempts: number; max_attempts: number } | undefined;
  if (!row) return "stale";

  const exhausted = row.attempts >= row.max_attempts;
  const nextState = exhausted ? "dead_letter" : "pending";
  const availableAt = exhausted
    ? now.toISOString()
    : new Date(now.getTime() + (options.backoffMs ?? 1000) * 2 ** row.attempts).toISOString();

  db.prepare(
    `UPDATE jobs SET state = ?, available_at = ?, lease_owner = NULL, lease_expires_at = NULL,
     last_error = ?, updated_at = ? WHERE id = ? AND lease_fencing_token = ?`,
  ).run(nextState, availableAt, error, now.toISOString(), job.id, job.fencingToken);
  return nextState;
}

/** Returns expired leases to pending; the next lease gets a new fencing token. */
export function recoverExpiredJobs(db: DatabaseSync, now: Date = new Date()): number {
  const result = db
    .prepare(
      `UPDATE jobs SET state = 'pending', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
       WHERE state IN ('leased','running') AND lease_expires_at < ?`,
    )
    .run(now.toISOString(), now.toISOString());
  return Number(result.changes);
}

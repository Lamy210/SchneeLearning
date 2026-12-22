import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import {
  cancelJob,
  completeJob,
  enqueueJob,
  failJob,
  heartbeatJob,
  leaseJob,
  recoverExpiredJobs,
} from "../../src/memory/local/jobs.js";

let db: DatabaseSync;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
});

afterEach(() => {
  db.close();
});

describe("job queue", () => {
  it("is idempotent by key", () => {
    const first = enqueueJob(db, { type: "t", idempotencyKey: "k1", payload: {} });
    const second = enqueueJob(db, { type: "t", idempotencyKey: "k1", payload: {} });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
  });

  it("leases a job to only one worker", () => {
    enqueueJob(db, { type: "t", idempotencyKey: "k1", payload: {} });
    expect(leaseJob(db, "worker-a")).toBeDefined();
    expect(leaseJob(db, "worker-b")).toBeUndefined();
  });

  it("rejects stale workers with fencing tokens", () => {
    enqueueJob(db, { type: "t", idempotencyKey: "k1", payload: {} });
    const first = leaseJob(db, "worker-a");
    expect(first).toBeDefined();
    if (!first) return;
    expect(recoverExpiredJobs(db, new Date(Date.now() + 120_000))).toBe(1);
    const second = leaseJob(db, "worker-b");
    expect(second).toBeDefined();
    if (!second) return;
    expect(second.fencingToken).toBe(first.fencingToken + 1);
    expect(completeJob(db, first)).toBe(false);
    expect(heartbeatJob(db, first)).toBe(false);
    expect(completeJob(db, second)).toBe(true);
  });

  it("moves exhausted jobs to dead letter", () => {
    enqueueJob(db, { type: "t", idempotencyKey: "k1", payload: {}, maxAttempts: 1 });
    const job = leaseJob(db, "worker-a");
    expect(job).toBeDefined();
    if (!job) return;
    expect(failJob(db, job, "boom")).toBe("dead_letter");
  });

  it("retries with backoff", () => {
    enqueueJob(db, { type: "t", idempotencyKey: "k1", payload: {}, maxAttempts: 2 });
    const job = leaseJob(db, "worker-a");
    if (!job) throw new Error("expected a lease");
    expect(failJob(db, job, "boom", { backoffMs: 1000 })).toBe("pending");
    expect(leaseJob(db, "worker-b")).toBeUndefined();
    expect(leaseJob(db, "worker-b", { now: new Date(Date.now() + 10_000) })).toBeDefined();
  });

  it("does not lease a delayed job early", () => {
    enqueueJob(db, {
      type: "t",
      idempotencyKey: "k1",
      payload: {},
      availableAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(leaseJob(db, "worker-a")).toBeUndefined();
    expect(leaseJob(db, "worker-a", { now: new Date(Date.now() + 120_000) })).toBeDefined();
  });
});

describe("job recovery", () => {
  it("dead-letters jobs that exhaust attempts through lease recovery", () => {
    enqueueJob(db, { type: "t", idempotencyKey: "k1", payload: {}, maxAttempts: 1 });
    const job = leaseJob(db, "worker-a");
    if (!job) throw new Error("expected a lease");
    const future = new Date(Date.now() + 120_000);
    expect(recoverExpiredJobs(db, future)).toBe(0);
    const row = db.prepare("SELECT state FROM jobs WHERE id = ?").get(job.id) as { state: string };
    expect(row.state).toBe("dead_letter");
  });

  it("rejects a stale failure after a new lease", () => {
    enqueueJob(db, { type: "t", idempotencyKey: "k1", payload: {}, maxAttempts: 5 });
    const first = leaseJob(db, "worker-a");
    if (!first) throw new Error("expected a lease");
    recoverExpiredJobs(db, new Date(Date.now() + 120_000));
    const second = leaseJob(db, "worker-b");
    expect(second).toBeDefined();
    expect(failJob(db, first, "late")).toBe("stale");
  });
});

describe("job cancellation", () => {
  it("cancels a pending job so it is never leased", () => {
    const pending = enqueueJob(db, { type: "t", idempotencyKey: "k1", payload: {} });
    expect(cancelJob(db, pending.id)).toBe("canceled");
    expect(leaseJob(db, "worker-a")).toBeUndefined();
    const row = db
      .prepare("SELECT state, lease_owner, lease_expires_at FROM jobs WHERE id = ?")
      .get(pending.id);
    expect(row).toEqual({ state: "canceled", lease_owner: null, lease_expires_at: null });
    expect(cancelJob(db, pending.id)).toBe("already-terminal");
    expect(cancelJob(db, "missing")).toBe("not-found");
  });

  it("fences the old lease of a canceled job", () => {
    enqueueJob(db, { type: "t", idempotencyKey: "k2", payload: {} });
    const job = leaseJob(db, "worker-a");
    if (!job) throw new Error("expected a lease");
    expect(cancelJob(db, job.id)).toBe("canceled");
    expect(completeJob(db, job)).toBe(false);
    expect(failJob(db, job, "late")).toBe("stale");
    expect(heartbeatJob(db, job)).toBe(false);
    expect(recoverExpiredJobs(db, new Date(Date.now() + 120_000))).toBe(0);
    const row = db
      .prepare("SELECT state, lease_fencing_token FROM jobs WHERE id = ?")
      .get(job.id) as { state: string; lease_fencing_token: number };
    expect(row.state).toBe("canceled");
    // Cancellation advances the fence, so later (jobId, token) checks reject it.
    expect(row.lease_fencing_token).toBeGreaterThan(job.fencingToken);
  });

  it("keeps the idempotency key of a canceled job", () => {
    const queued = enqueueJob(db, { type: "t", idempotencyKey: "k3", payload: {} });
    cancelJob(db, queued.id);
    expect(enqueueJob(db, { type: "t", idempotencyKey: "k3", payload: {} })).toEqual({
      id: queued.id,
      created: false,
    });
    expect(leaseJob(db, "worker-a")).toBeUndefined();
  });

  it("cancels a running job and reports terminal ones", () => {
    enqueueJob(db, { type: "t", idempotencyKey: "k4", payload: {} });
    const running = leaseJob(db, "worker-a");
    if (!running) throw new Error("expected a lease");
    db.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(running.id);
    expect(cancelJob(db, running.id)).toBe("canceled");

    const done = enqueueJob(db, { type: "t", idempotencyKey: "k5", payload: {} });
    const doneJob = leaseJob(db, "worker-b");
    if (!doneJob) throw new Error("expected a lease");
    completeJob(db, doneJob);
    expect(cancelJob(db, done.id)).toBe("already-terminal");
  });
});

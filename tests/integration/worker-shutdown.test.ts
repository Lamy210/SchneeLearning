import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../../src/cli/commands/init.js";
import { runWorker } from "../../src/cli/commands/worker.js";
import { openDatabase } from "../../src/memory/local/db.js";
import { enqueueJob } from "../../src/memory/local/jobs.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function databasePath(cwd: string): string {
  return join(cwd, ".schnee", "local", "schnee.db");
}

function enqueue(cwd: string, key: string): void {
  const db = openDatabase(databasePath(cwd));
  try {
    enqueueJob(db, { type: "session.checkpoint", idempotencyKey: key, payload: {} });
  } finally {
    db.close();
  }
}

function jobStates(cwd: string): string[] {
  const db = openDatabase(databasePath(cwd));
  try {
    return (
      db.prepare("SELECT state FROM jobs ORDER BY idempotency_key").all() as { state: string }[]
    ).map((row) => row.state);
  } finally {
    db.close();
  }
}

describe("worker loop shutdown", () => {
  it("wakes an idle watch loop as soon as it is aborted", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-worker-"));
    const cwd = dir;
    runInit({ cwd });
    const controller = new AbortController();
    // One idle period is far longer than the test timeout: only the abort
    // listener resolving the sleep lets this finish.
    const loop = runWorker({
      cwd,
      watch: true,
      idleMs: 60_000,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 20);
    const started = performance.now();
    await loop;
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("exits immediately when the signal is already aborted", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-worker-"));
    const cwd = dir;
    runInit({ cwd });
    const controller = new AbortController();
    controller.abort();
    await runWorker({ cwd, watch: true, idleMs: 1, signal: controller.signal });
  });

  it("processes queued jobs and honours max-jobs", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-worker-"));
    const cwd = dir;
    runInit({ cwd });
    enqueue(cwd, "job-1");
    enqueue(cwd, "job-2");
    await runWorker({ cwd, maxJobs: 1 });
    expect(jobStates(cwd).filter((state) => state === "succeeded")).toHaveLength(1);
    await runWorker({ cwd });
    expect(jobStates(cwd)).toEqual(["succeeded", "succeeded"]);
  });
});

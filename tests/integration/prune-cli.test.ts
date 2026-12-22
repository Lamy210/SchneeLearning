import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../../src/cli/commands/init.js";
import { runPrune } from "../../src/cli/commands/prune.js";
import { openDatabase } from "../../src/memory/local/db.js";
import { appendEvent, countEvents } from "../../src/memory/local/events.js";
import { enqueueJob } from "../../src/memory/local/jobs.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const input = {
  type: "prompt.submitted",
  source: { client: "claude-code", clientInstanceId: "inst-1" },
  sessionId: "ses-1",
  scopeKey: "org-a__repo-a",
  trust: "T1" as const,
  occurredAt: "2026-12-18T00:00:00.000Z",
  externalId: "ext-1",
  contentHash: "a".repeat(64),
  payload: { text: "hello" },
  redaction: { applied: false, detectors: [], fields: [], classification: "D1" as const },
};

function databasePath(cwd: string): string {
  return join(cwd, ".schnee", "local", "schnee.db");
}

function appendOne(cwd: string): void {
  const db = openDatabase(databasePath(cwd));
  try {
    appendEvent(db, input);
  } finally {
    db.close();
  }
}

function eventCount(cwd: string): number {
  const db = openDatabase(databasePath(cwd));
  try {
    return countEvents(db);
  } finally {
    db.close();
  }
}

describe("prune CLI (DATA-014)", () => {
  it("reports a dry run without deleting, then deletes before the date", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-prune-"));
    runInit({ cwd: dir });
    appendOne(dir);

    const dry = runPrune({ cwd: dir, before: "2999-01-01T00:00:00.000Z", dryRun: true });
    expect(dry.deletedEvents).toBe(1);
    expect(eventCount(dir)).toBe(1);

    const done = runPrune({ cwd: dir, before: "2999-01-01T00:00:00.000Z", dryRun: false });
    expect(done.deletedEvents).toBe(1);
    expect(eventCount(dir)).toBe(0);
  });

  it("keeps events whose date is after the cutoff", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-prune-"));
    runInit({ cwd: dir });
    appendOne(dir);
    const result = runPrune({ cwd: dir, before: "2000-01-01T00:00:00.000Z", dryRun: false });
    expect(result.deletedEvents).toBe(0);
    expect(eventCount(dir)).toBe(1);
  });

  it("keeps events referenced by active jobs", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-prune-"));
    runInit({ cwd: dir });
    const db = openDatabase(databasePath(dir));
    try {
      const appended = appendEvent(db, input);
      enqueueJob(db, {
        type: "learning.ingest",
        idempotencyKey: "job-1",
        payload: { eventKey: appended.event.eventKey },
      });
    } finally {
      db.close();
    }
    const result = runPrune({ cwd: dir, before: "2999-01-01T00:00:00.000Z", dryRun: false });
    expect(result.deletedEvents).toBe(0);
    expect(result.keptForJobs).toBe(1);
    expect(eventCount(dir)).toBe(1);
  });

  it("rejects an invalid date and an uninitialized directory", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-prune-"));
    const cwd = dir;
    expect(() => runPrune({ cwd, dryRun: true })).toThrow(/local database not found/);
    runInit({ cwd });
    expect(() => runPrune({ cwd, before: "not-a-date", dryRun: true })).toThrow(
      /invalid --before date/,
    );
  });
});

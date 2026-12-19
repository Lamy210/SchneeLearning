import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { enqueueJob } from "../../src/memory/local/jobs.js";
import { purgeRetention } from "../../src/memory/local/retention.js";

const NOW = new Date("2026-12-19T00:00:00.000Z");

let db: DatabaseSync;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
});

afterEach(() => {
  db.close();
});

function insertEvent(id: string, eventKey: string, recordedAt: string): void {
  db.prepare(
    `INSERT INTO events (id, event_key, type, session_id, scope_key, trust, occurred_at, recorded_at, content_hash, payload, redaction)
     VALUES (?, ?, 'prompt.submitted', NULL, 'org-a__repo-a', 'T1', ?, ?, ?, '{"text":"raw"}', '{"applied":false,"detectors":[],"fields":[],"classification":"D1"}')`,
  ).run(id, eventKey, recordedAt, recordedAt, "c".repeat(64));
}

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

const POLICY = { eventsDays: 90, rawSessionDays: 30 };

describe("retention", () => {
  it("deletes events past the retention window and keeps recent ones", () => {
    insertEvent("ev_old", "k_old", daysAgo(120));
    insertEvent("ev_mid", "k_mid", daysAgo(60));
    insertEvent("ev_new", "k_new", daysAgo(1));

    const result = purgeRetention(db, POLICY, { now: NOW });
    expect(result.deletedEvents).toBe(1);
    expect(result.dryRun).toBe(false);
    const ids = (db.prepare("SELECT id FROM events ORDER BY id").all() as { id: string }[]).map(
      (row) => row.id,
    );
    expect(ids).toEqual(["ev_mid", "ev_new"]);
  });

  it("clears raw payloads of surviving but old session data", () => {
    insertEvent("ev_mid", "k_mid", daysAgo(60));
    const result = purgeRetention(db, POLICY, { now: NOW });
    expect(result.clearedPayloads).toBe(1);
    const row = db.prepare("SELECT payload FROM events WHERE id = 'ev_mid'").get() as {
      payload: string;
    };
    expect(JSON.parse(row.payload)).toEqual({ purged: true });
  });

  it("keeps events referenced by non-terminal jobs", () => {
    insertEvent("ev_old", "k_old", daysAgo(120));
    enqueueJob(db, {
      type: "learning.ingest",
      idempotencyKey: "j1",
      payload: { eventKey: "k_old" },
    });
    const result = purgeRetention(db, POLICY, { now: NOW });
    expect(result.deletedEvents).toBe(0);
    expect(result.keptForJobs).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 1 });
  });

  it("does not change anything in a dry run", () => {
    insertEvent("ev_old", "k_old", daysAgo(120));
    const result = purgeRetention(db, POLICY, { now: NOW, dryRun: true });
    expect(result.deletedEvents).toBe(1);
    expect(result.dryRun).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 1 });
  });
});

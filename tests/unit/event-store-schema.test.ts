import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate, openDatabase, schemaVersion } from "../../src/memory/local/db.js";

function tables(db: DatabaseSync): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
      name: string;
    }[]
  ).map((row) => row.name);
}

function indexes(db: DatabaseSync): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name").all() as {
      name: string;
    }[]
  ).map((row) => row.name);
}

describe("0006_learning_sessions migration (tasks 1.2/1.3)", () => {
  it("creates the learning and session foundation tables", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const names = tables(db);
      for (const table of [
        "events",
        "jobs",
        "episodes",
        "candidates",
        "sessions",
        "session_snapshots",
        "usage",
        "cache",
        "metadata",
        "schema_migrations",
      ]) {
        expect(names).toContain(table);
      }
      expect(schemaVersion(db)).toBe("0006_learning_sessions");
    } finally {
      db.close();
    }
  });

  it("creates the required indexes", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const names = indexes(db);
      expect(names).toContain("candidates_episode");
      expect(names).toContain("candidates_content_hash");
      expect(names).toContain("events_session_time");
      expect(names).toContain("jobs_ready");
      // UNIQUE constraints from 0001 are enforced as auto-indexes.
      const eventKey = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'events'").get() as {
        sql: string;
      };
      expect(eventKey.sql).toContain("event_key TEXT NOT NULL UNIQUE");
      const jobs = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'jobs'").get() as {
        sql: string;
      };
      expect(jobs.sql).toContain("idempotency_key TEXT NOT NULL UNIQUE");
    } finally {
      db.close();
    }
  });

  it("is idempotent and preserves existing rows", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      db.prepare(
        "INSERT INTO metadata (key, value, updated_at) VALUES ('probe', 'v', '2026-12-29T00:00:00.000Z')",
      ).run();
      expect(migrate(db)).toEqual([]);
      const row = db.prepare("SELECT value FROM metadata WHERE key = 'probe'").get() as {
        value: string;
      };
      expect(row.value).toBe("v");
    } finally {
      db.close();
    }
  });
});

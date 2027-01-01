import { DatabaseSync, type DatabaseSync as Db } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, migrate, openDatabase, schemaVersion } from "../../src/memory/local/db.js";

function tables(db: Db): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
      name: string;
    }[]
  ).map((row) => row.name);
}

function indexes(db: Db): string[] {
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
      expect(schemaVersion(db)).toBe("0007_nonce_consumptions");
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
    } finally {
      db.close();
    }
  });

  it("enforces event_key and idempotency_key uniqueness behaviorally", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      // Assert the constraint by violating it, not by matching DDL wording.
      const insertEvent = db.prepare(
        `INSERT INTO events (id, event_key, type, scope_key, trust, occurred_at, recorded_at, content_hash, payload, redaction)
         VALUES (?, ?, 't', 's', 'T0', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z', 'h', '{}', '{}')`,
      );
      insertEvent.run("ev1", "key-1");
      expect(() => insertEvent.run("ev2", "key-1")).toThrow(/UNIQUE/i);
      const insertJob = db.prepare(
        `INSERT INTO jobs (id, type, idempotency_key, payload, available_at, created_at, updated_at)
         VALUES (?, 't', ?, '{}', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z')`,
      );
      insertJob.run("job1", "idem-1");
      expect(() => insertJob.run("job2", "idem-1")).toThrow(/UNIQUE/i);
    } finally {
      db.close();
    }
  });

  it("upgrades a populated 0005 database applying only 0006 and preserving rows", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.slice(0, 5)) {
        db.exec(migration.sql);
        db.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(
          migration.id,
          "2026-01-01T00:00:00.000Z",
        );
      }
      db.prepare(
        `INSERT INTO events (id, event_key, type, scope_key, trust, occurred_at, recorded_at, content_hash, payload, redaction)
         VALUES ('ev-legacy', 'legacy-key', 't', 's', 'T0', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'h', '{"a":1}', '{}')`,
      ).run();
      db.prepare(
        `INSERT INTO jobs (id, type, idempotency_key, payload, available_at, created_at, updated_at)
         VALUES ('job-legacy', 't', 'legacy-idem', '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      ).run();

      // DATA-012: forward-only. 0006 and 0007 apply; store data survives intact.
      expect(migrate(db)).toEqual(["0006_learning_sessions", "0007_nonce_consumptions"]);
      const event = db.prepare("SELECT payload FROM events WHERE id = 'ev-legacy'").get() as {
        payload: string;
      };
      expect(JSON.parse(event.payload)).toEqual({ a: 1 });
      expect(db.prepare("SELECT count(*) AS n FROM jobs WHERE id = 'job-legacy'").get()).toEqual({
        n: 1,
      });
      expect(migrate(db)).toEqual([]);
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

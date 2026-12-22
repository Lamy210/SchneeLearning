import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { integrityCheck, migrate, openDatabase } from "../../src/memory/local/db.js";
import { appendEvent, countEvents } from "../../src/memory/local/events.js";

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

describe("WAL crash recovery", () => {
  it("discards an uncommitted transaction from a copied WAL", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-wal-"));
    const databasePath = join(dir, "schnee.db");
    const db = openDatabase(databasePath);
    let spilled = false;
    try {
      migrate(db);
      const committed = appendEvent(db, input).event.eventKey;

      // An uncommitted transaction with a payload large enough to spill pages
      // into the WAL, as a crashed process would leave them.
      const walPath = `${databasePath}-wal`;
      const walBefore = statSync(walPath).size;
      db.exec("BEGIN IMMEDIATE");
      db.prepare(
        `INSERT INTO events (id, event_key, type, session_id, scope_key, trust, occurred_at, recorded_at, content_hash, payload, redaction)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "evt-crashed",
        "key-crashed",
        "prompt.submitted",
        "ses-1",
        "org-a__repo-a",
        "T1",
        "2026-12-18T00:00:01.000Z",
        "2026-12-18T00:00:01.000Z",
        "b".repeat(64),
        JSON.stringify({ text: "x".repeat(4 * 1024 * 1024) }),
        JSON.stringify({ applied: false, detectors: [], fields: [], classification: "D1" }),
      );
      // Whether uncommitted pages reach the WAL before commit depends on the
      // SQLite build's page-cache behaviour (they do under Node's node:sqlite).
      // When they do, the recovery assertions below are what prove they were discarded.
      spilled = statSync(walPath).size > walBefore;

      // Snapshot the files as a crash would leave them, then roll back.
      const crashDir = join(dir, "crash");
      mkdirSync(crashDir);
      copyFileSync(databasePath, join(crashDir, "schnee.db"));
      copyFileSync(`${databasePath}-wal`, join(crashDir, "schnee.db-wal"));
      db.exec("ROLLBACK");

      const recovered = openDatabase(join(crashDir, "schnee.db"));
      try {
        const keys = (
          recovered.prepare("SELECT event_key FROM events").all() as {
            event_key: string;
          }[]
        ).map((row) => row.event_key);
        expect(keys).toEqual([committed]);
        if (spilled) expect(keys).not.toContain("key-crashed");
        expect(countEvents(recovered)).toBe(1);
        expect(integrityCheck(recovered)).toBe("ok");
      } finally {
        recovered.close();
      }
    } finally {
      db.close();
    }
  });
});

import { mkdtempSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runBackup, runBackupVerify, runRestore } from "../../src/cli/commands/backup.js";
import { runDoctor } from "../../src/cli/commands/doctor.js";
import { runInit } from "../../src/cli/commands/init.js";
import { openDatabase } from "../../src/memory/local/db.js";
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
  payload: { text: "hello" },
  redaction: { applied: false, detectors: [], fields: [], classification: "D1" as const },
};

function databasePath(cwd: string): string {
  return join(cwd, ".schnee", "local", "schnee.db");
}

function event(externalId: string) {
  return { ...input, externalId, contentHash: externalId.padEnd(64, "a") };
}

function appendOne(cwd: string, externalId: string): void {
  const db = openDatabase(databasePath(cwd));
  try {
    appendEvent(db, event(externalId));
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

describe("backup and restore (DATA-016)", () => {
  it("captures uncheckpointed WAL data, restricts the file, and restores it", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    runInit({ cwd: dir });
    // Keep the writer open so its WAL is not checkpointed into the database.
    const writer = openDatabase(databasePath(dir));
    try {
      appendEvent(writer, event("ext-1"));
      const backup = runBackup({ cwd: dir });
      expect(backup.ok).toBe(true);
      expect(backup.schemaVersion).toBeDefined();
      expect(statSync(backup.path).mode & 0o777).toBe(0o600);
      expect(runBackupVerify(backup.path).ok).toBe(true);

      const snapshot = openDatabase(backup.path);
      try {
        expect(countEvents(snapshot)).toBe(1);
      } finally {
        snapshot.close();
      }

      appendEvent(writer, event("ext-2"));
    } finally {
      writer.close();
    }
    expect(eventCount(dir)).toBe(2);

    const restore = runRestore({ cwd: dir, file: runBackup({ cwd: dir }).path, yes: false });
    expect(restore.restored).toBe(false);

    // Restore the first backup: the second event disappears.
    const backups = readdirSync(join(dir, ".schnee", "local", "backups")).sort();
    const first = join(dir, ".schnee", "local", "backups", backups[0] as string);
    const done = runRestore({ cwd: dir, file: first, yes: true });
    expect(done.restored).toBe(true);
    expect(done.safetyBackup).toBeDefined();
    expect(eventCount(dir)).toBe(1);

    const report = runDoctor({ cwd: dir });
    expect(report.checks.find((check) => check.name === "database")?.ok).toBe(true);
    expect(report.checks.find((check) => check.name === "schema")?.ok).toBe(true);
  });

  it("rejects a truncated backup", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    const cwd = dir;
    runInit({ cwd });
    appendOne(cwd, "ext-1");
    const backup = runBackup({ cwd });
    truncateSync(backup.path, Math.floor(backup.bytes / 2));
    expect(runBackupVerify(backup.path).ok).toBe(false);
    expect(() => runRestore({ cwd, file: backup.path, yes: true })).toThrow(/invalid backup/);
  });

  it("rejects a non-database file", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    const cwd = dir;
    runInit({ cwd });
    const bad = join(cwd, "bad.db");
    writeFileSync(bad, "not a database");
    expect(runBackupVerify(bad).ok).toBe(false);
    expect(() => runRestore({ cwd, file: bad, yes: true })).toThrow(/invalid backup/);
  });

  it("refuses a backup from a newer schema", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    const cwd = dir;
    runInit({ cwd });
    appendOne(cwd, "ext-1");
    const backup = runBackup({ cwd });
    const future = new DatabaseSync(backup.path);
    try {
      future
        .prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)")
        .run("9999_future", "2026-01-01T00:00:00.000Z");
    } finally {
      future.close();
    }
    expect(() => runRestore({ cwd, file: backup.path, yes: true })).toThrow(
      /newer than this binary/,
    );
  });

  it("restores over a corrupt database", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    runInit({ cwd: dir });
    appendOne(dir, "ext-1");
    const backup = runBackup({ cwd: dir });
    writeFileSync(databasePath(dir), "garbage");
    const result = runRestore({ cwd: dir, file: backup.path, yes: true });
    expect(result.restored).toBe(true);
    // Nothing readable was there to back up.
    expect(result.safetyBackup).toBeUndefined();
    expect(eventCount(dir)).toBe(1);
  });

  it("reports WAL size and free disk space", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    runInit({ cwd: dir });
    const report = runDoctor({ cwd: dir });
    expect(report.checks.find((check) => check.name === "wal")?.ok).toBe(true);
    expect(report.checks.find((check) => check.name === "disk")?.ok).toBe(true);
  });
});

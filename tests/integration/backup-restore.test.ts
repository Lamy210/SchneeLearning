import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function appendOne(cwd: string, externalId: string): void {
  const db = openDatabase(databasePath(cwd));
  try {
    appendEvent(db, { ...input, externalId, contentHash: externalId.padEnd(64, "a") });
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
  it("backs up a WAL database, verifies it, and restores it", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    runInit({ cwd: dir });
    appendOne(dir, "ext-1");

    const backup = runBackup({ cwd: dir });
    expect(backup.ok).toBe(true);
    expect(backup.schemaVersion).toBeDefined();
    expect(backup.bytes).toBeGreaterThan(0);
    expect(runBackupVerify(backup.path).ok).toBe(true);

    appendOne(dir, "ext-2");
    expect(eventCount(dir)).toBe(2);

    const restore = runRestore({ cwd: dir, file: backup.path, yes: true });
    expect(restore.restored).toBe(true);
    expect(restore.safetyBackup).toBeDefined();
    expect(eventCount(dir)).toBe(1);

    const report = runDoctor({ cwd: dir });
    expect(report.checks.find((check) => check.name === "database")?.ok).toBe(true);
  });

  it("verifies without replacing unless confirmed", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    runInit({ cwd: dir });
    const backup = runBackup({ cwd: dir });
    const result = runRestore({ cwd: dir, file: backup.path, yes: false });
    expect(result.restored).toBe(false);
    expect(result.verification.ok).toBe(true);
  });

  it("refuses to restore an invalid backup", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    runInit({ cwd: dir });
    const bad = join(dir, "bad.db");
    writeFileSync(bad, "not a database");
    expect(runBackupVerify(bad).ok).toBe(false);
    const cwd = dir;
    expect(() => runRestore({ cwd, file: bad, yes: true })).toThrow(/invalid backup/);
  });

  it("reports WAL size and free disk space", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-"));
    runInit({ cwd: dir });
    const report = runDoctor({ cwd: dir });
    expect(report.checks.find((check) => check.name === "wal")?.ok).toBe(true);
    expect(report.checks.find((check) => check.name === "disk")?.ok).toBe(true);
  });
});

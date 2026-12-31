import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runBackup, runBackupVerify, runRestore } from "../../src/cli/commands/backup.js";
import { runDoctor } from "../../src/cli/commands/doctor.js";
import { runInit } from "../../src/cli/commands/init.js";
import { openDatabase } from "../../src/memory/local/db.js";
import { appendEvent, countEvents } from "../../src/memory/local/events.js";
import { activateKnowledgeWithApproval } from "../helpers/approve-knowledge-fixture.js";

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

  it("verifies governance chain after restore (GOV-009)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-gov-"));
    // Set up git repo with remote so repositoryScopeKey resolves.
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["checkout", "-b", "main"], { cwd: dir, stdio: "ignore" });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
      { cwd: dir, stdio: "ignore" },
    );
    runInit({ cwd: dir });
    // Prevent SQLite files from being tracked by git.
    writeFileSync(join(dir, ".gitignore"), ".schnee/local/\n");
    execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });

    const scopeKey = "Lamy210__SchneeLearning";
    const knId = "kn_00000000000000000000000030" as const;
    const record = {
      schemaVersion: 1 as const,
      id: knId,
      kind: "lesson" as const,
      scope: { level: "repository" as const, orgId: "Lamy210", repoId: "SchneeLearning" },
      generatedBy: { principalId: "pr_local" },
      title: "GOV-009 test",
      statement: "backup governance verification",
      confidence: 0.75,
      risk: "R0" as const,
      status: "proposed" as const,
      approvalEpoch: 0,
      version: 1,
      supersedes: [] as string[],
      related: [] as string[],
      contradicts: [] as string[],
      evidence: [{ type: "event" as const, id: "ev_00000000000000000000000001" }],
      durability: "persistent" as const,
      sourceEvents: [] as string[],
      text: {
        original: "backup governance verification",
        normalized: "backup governance verification",
        language: "en" as const,
        spans: [],
        segments: [],
        translations: [],
        aliases: [],
        termRefs: [],
      },
      tags: [] as string[],
      createdAt: "2026-12-31T00:00:00.000Z",
      updatedAt: "2026-12-31T00:00:00.000Z",
      classification: "D0" as const,
      contentHash: "a".repeat(64),
    };

    activateKnowledgeWithApproval({
      cwd: dir,
      scopeKey,
      record,
      advanceWatermark: true,
    });

    // Commit governance files so they survive backup/restore.
    execFileSync("git", ["add", ".schnee/governance/"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["add", ".schnee/knowledge/"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "add approved knowledge"], { cwd: dir, stdio: "ignore" });

    const backup = runBackup({ cwd: dir });
    const result = runRestore({ cwd: dir, file: backup.path, yes: true });
    expect(result.restored).toBe(true);
    expect(result.governanceVerification).toBeDefined();
    expect(result.governanceVerification!.ok).toBe(true);
    expect(result.governanceVerification!.scopeKey).toBe(scopeKey);
  });

  it("reports governance chain warning on restore when chain is invalid (GOV-009)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-backup-gov-bad-"));
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["checkout", "-b", "main"], { cwd: dir, stdio: "ignore" });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
      { cwd: dir, stdio: "ignore" },
    );
    runInit({ cwd: dir });
    writeFileSync(join(dir, ".gitignore"), ".schnee/local/\n");
    execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });

    const scopeKey = "Lamy210__SchneeLearning";
    const knId = "kn_00000000000000000000000031" as const;
    const record = {
      schemaVersion: 1 as const,
      id: knId,
      kind: "lesson" as const,
      scope: { level: "repository" as const, orgId: "Lamy210", repoId: "SchneeLearning" },
      generatedBy: { principalId: "pr_local" },
      title: "GOV-009 tamper test",
      statement: "governance chain tampered",
      confidence: 0.75,
      risk: "R0" as const,
      status: "proposed" as const,
      approvalEpoch: 0,
      version: 1,
      supersedes: [] as string[],
      related: [] as string[],
      contradicts: [] as string[],
      evidence: [{ type: "event" as const, id: "ev_00000000000000000000000002" }],
      durability: "persistent" as const,
      sourceEvents: [] as string[],
      text: {
        original: "governance chain tampered",
        normalized: "governance chain tampered",
        language: "en" as const,
        spans: [],
        segments: [],
        translations: [],
        aliases: [],
        termRefs: [],
      },
      tags: [] as string[],
      createdAt: "2026-12-31T00:00:00.000Z",
      updatedAt: "2026-12-31T00:00:00.000Z",
      classification: "D0" as const,
      contentHash: "b".repeat(64),
    };

    activateKnowledgeWithApproval({
      cwd: dir,
      scopeKey,
      record,
      advanceWatermark: true,
    });

    execFileSync("git", ["add", ".schnee/governance/"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["add", ".schnee/knowledge/"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "add approved knowledge"], { cwd: dir, stdio: "ignore" });

    const backup = runBackup({ cwd: dir });

    // Tamper the governance chain by modifying an approval hash.
    const govDir = join(dir, ".schnee", "governance", scopeKey, "approvals");
    const files = readdirSync(govDir).filter((f) => f.endsWith(".json"));
    const firstFile = join(govDir, files[0]!);
    const raw = JSON.parse(readFileSync(firstFile, "utf8")) as Record<string, unknown>;
    raw.hash = "0".repeat(64); // break the hash linkage
    writeFileSync(firstFile, JSON.stringify(raw));

    // Restore still succeeds, but governance verification should fail.
    const result = runRestore({ cwd: dir, file: backup.path, yes: true });
    expect(result.restored).toBe(true);
    expect(result.governanceVerification).toBeDefined();
    expect(result.governanceVerification!.ok).toBe(false);
    expect(result.governanceVerification!.errors.length).toBeGreaterThan(0);
  });
});

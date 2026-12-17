import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runDoctor } from "../../src/cli/commands/doctor.js";
import { runInit } from "../../src/cli/commands/init.js";
import { MIGRATIONS, openDatabase, schemaVersion } from "../../src/memory/local/db.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("init", () => {
  it("creates config and database idempotently", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-init-"));
    const first = runInit({ cwd: dir });
    expect(first.createdConfig).toBe(true);
    expect(existsSync(first.configPath)).toBe(true);
    expect(existsSync(first.databasePath)).toBe(true);

    const db = openDatabase(first.databasePath);
    expect(schemaVersion(db)).toBe(MIGRATIONS.at(-1)?.id);
    db.close();

    const second = runInit({ cwd: dir });
    expect(second.createdConfig).toBe(false);
    expect(second.applied).toEqual([]);
  });

  it("passes blocking doctor checks after init", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-init-"));
    runInit({ cwd: dir });
    const report = runDoctor({ cwd: dir });
    const blocking = report.checks.filter((check) => check.blocking);
    expect(blocking.every((check) => check.ok)).toBe(true);
    expect(report.ok).toBe(true);
  });
});

describe("permissions and broken state", () => {
  it("restricts the local directory and database", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-init-"));
    const result = runInit({ cwd: dir });
    expect(statSync(join(dir, ".schnee")).mode & 0o777).toBe(0o700);
    expect(statSync(result.databasePath).mode & 0o777).toBe(0o600);
  });

  it("reports a broken database instead of crashing", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-init-"));
    mkdirSync(join(dir, ".schnee", "local"), { recursive: true });
    writeFileSync(join(dir, ".schnee", "local", "schnee.db"), "not a database");
    const report = runDoctor({ cwd: dir });
    expect(report.ok).toBe(false);
    expect(report.checks.find((check) => check.name === "database")?.ok).toBe(false);
  });
});

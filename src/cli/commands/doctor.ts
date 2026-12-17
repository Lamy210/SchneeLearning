import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hasFts5, integrityCheck, openDatabase, schemaVersion } from "../../memory/local/db.js";
import { parseConfig } from "../../shared/config.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  blocking: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

export interface DoctorOptions {
  cwd: string;
}

function commandVersion(command: string, args: string[]): string | undefined {
  try {
    return execFileSync(command, args, { encoding: "utf8" }).trim();
  } catch {
    return undefined;
  }
}

export function runDoctor(options: DoctorOptions): DoctorReport {
  const checks: DoctorCheck[] = [];

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push({
    name: "node",
    ok: nodeMajor >= 24,
    blocking: true,
    detail: process.version,
  });

  const git = commandVersion("git", ["--version"]);
  checks.push({ name: "git", ok: git !== undefined, blocking: true, detail: git ?? "not found" });

  const openspec = commandVersion("openspec", ["--version"]);
  checks.push({
    name: "openspec",
    ok: openspec !== undefined,
    blocking: false,
    detail: openspec ?? "not found",
  });

  const configPath = join(options.cwd, "schnee.config.json");
  if (existsSync(configPath)) {
    try {
      parseConfig(JSON.parse(readFileSync(configPath, "utf8")));
      checks.push({ name: "config", ok: true, blocking: true, detail: configPath });
    } catch (error) {
      checks.push({
        name: "config",
        ok: false,
        blocking: true,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  } else {
    checks.push({
      name: "config",
      ok: false,
      blocking: false,
      detail: "schnee.config.json not found (run `schnee init`)",
    });
  }

  const databasePath = join(options.cwd, ".schnee", "local", "schnee.db");
  if (existsSync(databasePath)) {
    try {
      const db = openDatabase(databasePath);
      try {
        const integrity = integrityCheck(db);
        checks.push({
          name: "database",
          ok: integrity === "ok",
          blocking: true,
          detail: `${databasePath} (${schemaVersion(db) ?? "no migrations"})`,
        });
      } finally {
        db.close();
      }
    } catch (error) {
      checks.push({
        name: "database",
        ok: false,
        blocking: true,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
    const probe = openDatabase(":memory:");
    try {
      checks.push({
        name: "fts5",
        ok: hasFts5(probe),
        blocking: true,
        detail: "FTS5 trigram availability",
      });
    } finally {
      probe.close();
    }
  } else {
    checks.push({
      name: "database",
      ok: false,
      blocking: false,
      detail: "not initialized (run `schnee init`)",
    });
  }

  const hookPath = join(options.cwd, ".git", "hooks", "pre-commit");
  checks.push({
    name: "hooks",
    ok: existsSync(hookPath),
    blocking: false,
    detail: existsSync(hookPath) ? hookPath : "no pre-commit hook (run `lefthook install`)",
  });

  return { ok: checks.filter((check) => check.blocking).every((check) => check.ok), checks };
}

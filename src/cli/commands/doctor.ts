import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { runHookPreflight } from "../../hooks/preflight.js";
import {
  hasFts5,
  integrityCheck,
  MIGRATIONS,
  openDatabase,
  schemaVersion,
} from "../../memory/local/db.js";
import { localDatabasePath } from "../../memory/local/paths.js";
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

  const databasePath = localDatabasePath(options.cwd);
  if (existsSync(databasePath)) {
    // Measure the WAL before opening: closing the last connection checkpoints it.
    const walBytes = statSync(`${databasePath}-wal`, { throwIfNoEntry: false })?.size ?? 0;
    try {
      const db = openDatabase(databasePath);
      try {
        const integrity = integrityCheck(db);
        const version = schemaVersion(db);
        const latest = MIGRATIONS.at(-1)?.id;
        checks.push({
          name: "database",
          ok: integrity === "ok",
          blocking: true,
          detail: `${databasePath} (${version ?? "no migrations"})`,
        });
        checks.push({
          name: "schema",
          ok: version === latest,
          blocking: false,
          detail:
            version === latest
              ? `${version ?? "none"} (latest)`
              : `${version ?? "none"} (latest ${latest ?? "none"})`,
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
    // DATA-016/DATA-015: WAL growth and free disk space are operational risks.
    checks.push({
      name: "wal",
      ok: walBytes < 64 * 1024 * 1024,
      blocking: false,
      detail: `${walBytes} bytes`,
    });
    try {
      const stats = statfsSync(dirname(databasePath));
      const freeBytes = stats.bavail * stats.bsize;
      checks.push({
        name: "disk",
        ok: freeBytes > 100 * 1024 * 1024,
        blocking: true,
        detail: `${Math.round(freeBytes / 1024 ** 2)}MB free`,
      });
    } catch (error) {
      checks.push({
        name: "disk",
        ok: false,
        blocking: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  } else {
    checks.push({
      name: "database",
      ok: false,
      blocking: false,
      detail: "not initialized (run `schnee init`)",
    });
  }

  const hookPreflight = runHookPreflight(options.cwd);
  const hookPath = join(options.cwd, ".git", "hooks", "pre-commit");
  let hookDetail: string;
  if (!hookPreflight.ok) {
    const summary = hookPreflight.conflicts.map((c) => c.detail).join("; ");
    hookDetail = `foreign hooks detected (${summary}) — run \`schnee hooks preflight\` before install`;
  } else if (hookPreflight.lefthookManaged || existsSync(hookPath)) {
    hookDetail = existsSync(hookPath) ? hookPath : "lefthook installed";
  } else {
    hookDetail = "no pre-commit hook (run `schnee hooks install`)";
  }
  checks.push({
    name: "hooks",
    ok: hookPreflight.ok && (hookPreflight.lefthookManaged || existsSync(hookPath)),
    blocking: false,
    detail: hookDetail,
  });

  return { ok: checks.filter((check) => check.blocking).every((check) => check.ok), checks };
}

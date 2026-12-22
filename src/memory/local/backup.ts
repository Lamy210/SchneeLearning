import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { integrityCheck, openDatabase, schemaVersion } from "./db.js";

export interface BackupVerification {
  path: string;
  ok: boolean;
  integrity: string;
  schemaVersion: string | undefined;
}

export interface BackupResult extends BackupVerification {
  bytes: number;
}

export interface RestoreResult {
  path: string;
  /** Backup of the database that was replaced, when one existed and was readable. */
  safetyBackup: string | undefined;
}

/** Backups live beside the database under `.schnee/local/backups/` (DATA-013). */
export function defaultBackupDir(databasePath: string): string {
  return join(dirname(databasePath), "backups");
}

/**
 * Checks that a backup is a readable SQLite database with a clean integrity
 * check (DATA-016). Never throws for an invalid file: returns ok=false.
 */
export function verifyBackup(path: string): BackupVerification {
  if (!existsSync(path)) throw new Error(`backup not found: ${path}`);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const integrity = integrityCheck(db);
    return { path, ok: integrity === "ok", integrity, schemaVersion: schemaVersion(db) };
  } catch (error) {
    return {
      path,
      ok: false,
      integrity: error instanceof Error ? error.message : String(error),
      schemaVersion: undefined,
    };
  } finally {
    db?.close();
  }
}

/**
 * Creates a consistent online snapshot with `VACUUM INTO`, which includes
 * committed WAL content, then verifies it (DATA-016).
 */
export function createBackup(
  databasePath: string,
  options: { outDir?: string; now?: Date } = {},
): BackupResult {
  if (!existsSync(databasePath)) throw new Error(`database not found: ${databasePath}`);
  const outDir = options.outDir ?? defaultBackupDir(databasePath);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const stamp = (options.now ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const path = join(outDir, `schnee-${stamp}.db`);
  const db = openDatabase(databasePath);
  try {
    db.prepare("VACUUM INTO ?").run(path);
  } finally {
    db.close();
  }
  const verification = verifyBackup(path);
  if (!verification.ok) {
    rmSync(path, { force: true });
    throw new Error(`backup failed verification: ${verification.integrity}`);
  }
  return { ...verification, bytes: statSync(path).size };
}

/**
 * Replaces the database with a verified backup (DATA-016). The current
 * database is backed up first when it is readable, and stale WAL/SHM files are
 * removed so they cannot be replayed over the restored file.
 */
export function restoreBackup(backupPath: string, databasePath: string): RestoreResult {
  const verification = verifyBackup(backupPath);
  if (!verification.ok) {
    throw new Error(`refusing to restore an invalid backup: ${verification.integrity}`);
  }
  let safetyBackup: string | undefined;
  if (existsSync(databasePath)) {
    try {
      safetyBackup = createBackup(databasePath).path;
    } catch {
      // A corrupt database cannot be backed up; restore is exactly for that case.
    }
  }
  rmSync(`${databasePath}-wal`, { force: true });
  rmSync(`${databasePath}-shm`, { force: true });
  copyFileSync(backupPath, databasePath);
  chmodSync(databasePath, 0o600);
  const restored = verifyBackup(databasePath);
  if (!restored.ok) {
    throw new Error(`restored database failed verification: ${restored.integrity}`);
  }
  return { path: databasePath, safetyBackup };
}

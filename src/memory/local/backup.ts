import { randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { integrityCheck, MIGRATIONS, migrate, openDatabase, schemaVersion } from "./db.js";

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
  verification: BackupVerification;
  /** Backup of the database that was replaced, when one existed and was readable. */
  safetyBackup: string | undefined;
}

/** Backups live beside the database under `.schnee/local/backups/` (DATA-013). */
export function defaultBackupDir(databasePath: string): string {
  return join(dirname(databasePath), "backups");
}

/** Latest schema version this binary knows about. */
export function latestSchemaVersion(): string | undefined {
  return MIGRATIONS.at(-1)?.id;
}

/**
 * Checks that a backup is a readable SQLite database with a clean integrity
 * check (DATA-016). An invalid file returns ok=false; only a missing path
 * throws.
 */
export function verifyBackup(path: string): BackupVerification {
  if (!existsSync(path)) throw new Error(`backup not found: ${path}`);
  let db: DatabaseSync | undefined;
  let integrity: string;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    integrity = integrityCheck(db);
  } catch (error) {
    db?.close();
    return {
      path,
      ok: false,
      integrity: error instanceof Error ? error.message : String(error),
      schemaVersion: undefined,
    };
  }
  let version: string | undefined;
  if (integrity === "ok") {
    try {
      version = schemaVersion(db);
    } catch {
      version = undefined;
    }
  }
  db.close();
  return { path, ok: integrity === "ok", integrity, schemaVersion: version };
}

/**
 * Creates a consistent online snapshot with `VACUUM INTO`, which includes
 * committed WAL content, then verifies it and restricts it to the owner like
 * the database itself (DATA-016, security-model backup classification).
 */
export function createBackup(
  databasePath: string,
  options: { outDir?: string; now?: Date } = {},
): BackupResult {
  if (!existsSync(databasePath)) throw new Error(`database not found: ${databasePath}`);
  const outDir = options.outDir ?? defaultBackupDir(databasePath);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const stamp = (options.now ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const path = join(outDir, `schnee-${stamp}-${randomUUID().slice(0, 8)}.db`);
  const db = openDatabase(databasePath);
  try {
    db.prepare("VACUUM INTO ?").run(path);
  } finally {
    db.close();
  }
  // VACUUM INTO honours the umask (0644 by default); backups hold D2 data.
  chmodSync(path, 0o600);
  const verification = verifyBackup(path);
  if (!verification.ok) {
    rmSync(path, { force: true });
    throw new Error(`backup failed verification: ${verification.integrity}`);
  }
  return { ...verification, bytes: statSync(path).size };
}

function isCorruptDatabase(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not a database|malformed/i.test(message);
}

/**
 * Replaces the database with a verified backup (DATA-016). The current
 * database is backed up first when readable, the swap happens under an
 * exclusive lock after a successful WAL checkpoint (so another process using
 * the database aborts it), stale WAL/SHM/journal files are removed, and the
 * restored database is migrated forward and verified.
 */
export function restoreBackup(backupPath: string, databasePath: string): RestoreResult {
  const verification = verifyBackup(backupPath);
  if (!verification.ok) {
    throw new Error(`refusing to restore an invalid backup: ${verification.integrity}`);
  }
  const latest = latestSchemaVersion();
  if (verification.schemaVersion && latest && verification.schemaVersion > latest) {
    throw new Error(
      `backup schema ${verification.schemaVersion} is newer than this binary (${latest})`,
    );
  }

  let safetyBackup: string | undefined;
  if (existsSync(databasePath)) {
    try {
      safetyBackup = createBackup(databasePath).path;
    } catch {
      // A corrupt database cannot be backed up; restoring is exactly for that case.
    }
  }
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });

  const lock = (() => {
    if (!existsSync(databasePath)) return undefined;
    try {
      return openDatabase(databasePath);
    } catch (error) {
      // A corrupt database cannot even be opened; it is what we replace.
      if (isCorruptDatabase(error)) return undefined;
      throw error;
    }
  })();
  const tempPath = `${databasePath}.restore-${process.pid}`;
  let locked = false;
  try {
    if (lock) {
      try {
        const checkpoint = lock.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as {
          busy: number;
        };
        if (checkpoint.busy !== 0) {
          throw new Error("database is in use by another process; stop it and retry");
        }
        lock.exec("BEGIN EXCLUSIVE");
        locked = true;
      } catch (error) {
        // A corrupt database cannot be checkpointed or locked; it is what we replace.
        if (!isCorruptDatabase(error)) throw error;
      }
    }
    try {
      copyFileSync(backupPath, tempPath);
      chmodSync(tempPath, 0o600);
      const copied = verifyBackup(tempPath);
      if (!copied.ok) throw new Error(`restored database failed verification: ${copied.integrity}`);
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        rmSync(`${databasePath}${suffix}`, { force: true });
      }
      renameSync(tempPath, databasePath);
    } finally {
      rmSync(tempPath, { force: true });
    }
  } finally {
    if (lock) {
      if (locked) {
        try {
          lock.exec("COMMIT");
        } catch {
          // nothing to release
        }
      }
      lock.close();
    }
  }

  // Older backups are brought forward so `doctor` sees a consistent schema.
  const restored = openDatabase(databasePath);
  try {
    migrate(restored);
  } finally {
    restored.close();
  }
  const final = verifyBackup(databasePath);
  if (!final.ok) {
    const hint = safetyBackup ? `; previous database at ${safetyBackup}` : "";
    throw new Error(`restored database failed verification: ${final.integrity}${hint}`);
  }
  return { path: databasePath, verification: final, safetyBackup };
}

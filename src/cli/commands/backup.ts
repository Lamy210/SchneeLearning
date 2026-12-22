import { join } from "node:path";
import {
  type BackupResult,
  type BackupVerification,
  createBackup,
  restoreBackup,
  verifyBackup,
} from "../../memory/local/backup.js";

export function localDatabasePath(cwd: string): string {
  return join(cwd, ".schnee", "local", "schnee.db");
}

export interface BackupCommandOptions {
  cwd: string;
  out?: string;
}

export function runBackup(options: BackupCommandOptions): BackupResult {
  return createBackup(localDatabasePath(options.cwd), options.out ? { outDir: options.out } : {});
}

export function runBackupVerify(file: string): BackupVerification {
  return verifyBackup(file);
}

export interface RestoreCommandOptions {
  cwd: string;
  file: string;
  /** Restore only when the user explicitly confirmed the replacement. */
  yes: boolean;
}

export interface RestoreCommandResult {
  restored: boolean;
  verification: BackupVerification;
  safetyBackup?: string;
}

export function runRestore(options: RestoreCommandOptions): RestoreCommandResult {
  const verification = verifyBackup(options.file);
  if (!verification.ok) throw new Error(`invalid backup: ${verification.integrity}`);
  if (!options.yes) return { restored: false, verification };
  const result = restoreBackup(options.file, localDatabasePath(options.cwd));
  return {
    restored: true,
    verification,
    ...(result.safetyBackup ? { safetyBackup: result.safetyBackup } : {}),
  };
}

import {
  type BackupResult,
  type BackupVerification,
  createBackup,
  restoreBackup,
  verifyBackup,
} from "../../memory/local/backup.js";
import { localDatabasePath } from "../../memory/local/paths.js";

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
  if (!options.yes) {
    return { restored: false, verification: verifyBackup(options.file) };
  }
  const result = restoreBackup(options.file, localDatabasePath(options.cwd));
  return {
    restored: true,
    verification: result.verification,
    ...(result.safetyBackup ? { safetyBackup: result.safetyBackup } : {}),
  };
}

import { verifyGovernanceChain } from "../../governance/chain.js";
import {
  type BackupResult,
  type BackupVerification,
  createBackup,
  restoreBackup,
  verifyBackup,
} from "../../memory/local/backup.js";
import { localDatabasePath } from "../../memory/local/paths.js";
import { loadConfig } from "../../shared/config.js";
import { repositoryScopeKey } from "../../shared/scope.js";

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
  /** Governance chain verification after restore (GOV-009). */
  governanceVerification?: {
    ok: boolean;
    errors: string[];
    scopeKey: string;
  };
}

export function runRestore(options: RestoreCommandOptions): RestoreCommandResult {
  if (!options.yes) {
    return { restored: false, verification: verifyBackup(options.file) };
  }
  const result = restoreBackup(options.file, localDatabasePath(options.cwd));

  // GOV-009: verify governance chain after restore.
  let governanceVerification: RestoreCommandResult["governanceVerification"] | undefined;
  try {
    const config = loadConfig(options.cwd);
    const scopeKey = repositoryScopeKey(config);
    if (scopeKey) {
      const chainCheck = verifyGovernanceChain(options.cwd, scopeKey);
      governanceVerification = {
        ok: chainCheck.ok,
        errors: chainCheck.errors,
        scopeKey,
      };
    }
  } catch {
    // Config or chain load failure is non-fatal for restore itself.
    // The next sync/doctor will surface the issue.
  }

  return {
    restored: true,
    verification: result.verification,
    ...(result.safetyBackup ? { safetyBackup: result.safetyBackup } : {}),
    ...(governanceVerification ? { governanceVerification } : {}),
  };
}

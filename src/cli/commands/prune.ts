import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../../memory/local/db.js";
import { localDatabasePath } from "../../memory/local/paths.js";
import { type PurgeResult, purgeRetention } from "../../memory/local/retention.js";
import { loadConfig } from "../../shared/config.js";

export interface PruneOptions {
  cwd: string;
  /** ISO date: delete events recorded before it instead of the configured window. */
  before?: string;
  dryRun: boolean;
}

/** Applies retention to the local event store (DATA-014), protecting job anchors. */
export function runPrune(options: PruneOptions): PurgeResult {
  const databasePath = localDatabasePath(options.cwd);
  if (!existsSync(databasePath)) {
    throw new Error(`local database not found: ${databasePath} (run \`schnee init\`)`);
  }
  let before: Date | undefined;
  if (options.before !== undefined) {
    before = new Date(options.before);
    if (Number.isNaN(before.getTime())) throw new Error(`invalid --before date: ${options.before}`);
  }
  const config = loadConfig(options.cwd);
  // A dry run must not change anything, not even the journal mode or WAL.
  const db = options.dryRun
    ? new DatabaseSync(databasePath, { readOnly: true })
    : openDatabase(databasePath);
  try {
    if (options.dryRun) db.exec("PRAGMA busy_timeout = 5000");
    return purgeRetention(db, config.retention, {
      ...(before ? { before } : {}),
      dryRun: options.dryRun,
    });
  } finally {
    db.close();
  }
}

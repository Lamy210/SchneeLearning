import { existsSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../../memory/local/db.js";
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
  const databasePath = join(options.cwd, ".schnee", "local", "schnee.db");
  if (!existsSync(databasePath)) {
    throw new Error(`local database not found: ${databasePath} (run \`schnee init\`)`);
  }
  let before: Date | undefined;
  if (options.before !== undefined) {
    before = new Date(options.before);
    if (Number.isNaN(before.getTime())) throw new Error(`invalid --before date: ${options.before}`);
  }
  const config = loadConfig(options.cwd);
  const db = openDatabase(databasePath);
  try {
    return purgeRetention(db, config.retention, {
      ...(before ? { before } : {}),
      dryRun: options.dryRun,
    });
  } finally {
    db.close();
  }
}

import { existsSync } from "node:fs";
import { join } from "node:path";
import { syncGitKnowledgeToIndex } from "../../memory/git/sync.js";
import { migrate, openDatabase } from "../../memory/local/db.js";
import { SearchEngine } from "../../retrieval/engine.js";
import { loadConfig } from "../../shared/config.js";

export interface SyncCommandOptions {
  cwd: string;
  rebuild?: boolean;
}

export function runSync(options: SyncCommandOptions) {
  const databasePath = join(options.cwd, ".schnee", "local", "schnee.db");
  if (!existsSync(databasePath)) {
    throw new Error(`database not found: ${databasePath} (run schnee init)`);
  }
  const config = loadConfig(options.cwd);
  const db = openDatabase(databasePath);
  try {
    migrate(db);
    const engine = new SearchEngine(db, config.retrieval.weights);
    const result = syncGitKnowledgeToIndex(db, engine, {
      cwd: options.cwd,
      ...(options.rebuild === true ? { rebuild: true } : {}),
    });
    console.log(
      `sync: scanned=${result.scanned} active=${result.indexedActive} quarantined=${result.indexedQuarantined} revoked=${result.indexedRevoked} skipped=${result.skipped} purged=${result.purged}`,
    );
    if (result.errors.length > 0) {
      for (const error of result.errors) {
        console.error(`${error.path}: ${error.message}`);
      }
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

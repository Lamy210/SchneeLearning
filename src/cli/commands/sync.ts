import { existsSync } from "node:fs";
import { join } from "node:path";
import { listKnowledgeRecordPaths, readKnowledgeRecord } from "../../memory/git/knowledge.js";
import { syncGitKnowledgeToIndex } from "../../memory/git/sync.js";
import { migrate, openDatabase } from "../../memory/local/db.js";
import { configuredEmbeddingModel } from "../../retrieval/dense/config.js";
import {
  indexDocumentVectors,
  invalidateStaleVectors,
  staleVectorDocumentIds,
} from "../../retrieval/dense/store.js";
import { SearchEngine } from "../../retrieval/engine.js";
import { loadTermDictionaryFromCwd } from "../../retrieval/terms.js";
import { loadConfig } from "../../shared/config.js";

export interface SyncCommandOptions {
  cwd: string;
  rebuild?: boolean;
}

export async function runSync(options: SyncCommandOptions): Promise<void> {
  const databasePath = join(options.cwd, ".schnee", "local", "schnee.db");
  if (!existsSync(databasePath)) {
    throw new Error(`database not found: ${databasePath} (run schnee init)`);
  }
  const config = loadConfig(options.cwd);
  const db = openDatabase(databasePath);
  try {
    migrate(db);
    const engine = new SearchEngine(
      db,
      config.retrieval.weights,
      60,
      undefined,
      config.retrieval.bm25ColumnWeights,
      loadTermDictionaryFromCwd(options.cwd),
    );
    const result = syncGitKnowledgeToIndex(db, engine, {
      cwd: options.cwd,
      ...(options.rebuild === true ? { rebuild: true } : {}),
    });
    console.log(
      `sync: scanned=${result.scanned} active=${result.indexedActive} quarantined=${result.indexedQuarantined} revoked=${result.indexedRevoked} unchanged=${result.unchanged} changed=${result.changed} skipped=${result.skipped} purged=${result.purged}`,
    );
    const model = configuredEmbeddingModel(config, join(options.cwd, ".schnee", "local", "models"));
    if (model) {
      // Vectors follow the index: stale ones are dropped and missing ones
      // are recomputed from the same Git records (DENSE-003).
      invalidateStaleVectors(db, model.id);
      const stale = new Set(staleVectorDocumentIds(db, model.id));
      let indexed = 0;
      for (const path of listKnowledgeRecordPaths(options.cwd)) {
        try {
          const record = readKnowledgeRecord(path);
          if (!stale.has(record.id)) continue;
          await indexDocumentVectors(db, model, { id: record.id, text: record.text.original });
          indexed += 1;
        } catch (error) {
          // A model failure disables the dense arm; sync itself still succeeds.
          console.error(
            `dense: ${path}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      console.log(`sync: dense indexed=${indexed} model=${model.id}`);
    }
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

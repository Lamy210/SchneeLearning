import { existsSync } from "node:fs";
import { join } from "node:path";
import { migrate, openDatabase } from "../../memory/local/db.js";
import { loadAdaptiveSettingsSafe } from "../../retrieval/adaptive-settings.js";
import { SearchEngine } from "../../retrieval/engine.js";
import { loadTermDictionaryFromCwd } from "../../retrieval/terms.js";
import { loadConfig } from "../../shared/config.js";

export interface SearchCommandOptions {
  cwd: string;
  query: string;
  limit?: number;
}

export interface SearchCommandResult {
  noAnswer: boolean;
  hits: {
    documentId: string;
    rank: number;
    score: number;
    arms: string[];
    snippet: string;
  }[];
  plan: {
    klass: string;
    classificationReason: string;
    language: string;
    arms: string[];
  };
}

/**
 * Searches the local index directly without an MCP client connection.
 * This is the CLI fallback for task 7.5 of implement-bilingual-search.
 */
export function runSearch(options: SearchCommandOptions): SearchCommandResult {
  const databasePath = join(options.cwd, ".schnee", "local", "schnee.db");
  if (!existsSync(databasePath)) {
    throw new Error(`database not found: ${databasePath} (run schnee init)`);
  }
  const config = loadConfig(options.cwd);
  if (!config.organizationId || !config.repositoryId) {
    throw new Error("schnee.config.json must set organizationId and repositoryId");
  }
  const scopeKey = `${config.organizationId}__${config.repositoryId}`;
  const db = openDatabase(databasePath);
  try {
    migrate(db);
    const adaptive = loadAdaptiveSettingsSafe(options.cwd);
    if (adaptive.error !== undefined) {
      console.error(`adaptive settings ignored (${adaptive.error}); using the fixed baseline`);
    }
    const engine = new SearchEngine(
      db,
      config.retrieval.weights,
      60,
      adaptive.store ? { config: adaptive.store.current() } : undefined,
      config.retrieval.bm25ColumnWeights,
      loadTermDictionaryFromCwd(options.cwd),
    );
    const response = engine.search(options.query, {
      scopeKey,
      limit: options.limit ?? 10,
    });
    return {
      noAnswer: response.noAnswer,
      hits: response.hits.map((hit) => ({
        documentId: hit.documentId,
        rank: hit.rank,
        score: hit.fusedScore,
        arms: hit.arms.map((a) => a.arm),
        snippet: hit.snippet,
      })),
      plan: {
        klass: response.plan.klass,
        classificationReason: response.plan.classificationReason,
        language: response.plan.language,
        arms: response.plan.arms,
      },
    };
  } finally {
    db.close();
  }
}

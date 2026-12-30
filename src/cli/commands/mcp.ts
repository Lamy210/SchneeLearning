import { existsSync } from "node:fs";
import { join } from "node:path";
import { createLocalBackend } from "../../mcp/local-backend.js";
import { createMcpServer, runStdioServer } from "../../mcp/server.js";
import { migrate, openDatabase } from "../../memory/local/db.js";
import { loadAdaptiveSettingsSafe } from "../../retrieval/adaptive-settings.js";
import { configuredDenseOptions, configuredEmbeddingModel } from "../../retrieval/dense/config.js";
import { SearchEngine } from "../../retrieval/engine.js";
import { SearchService } from "../../retrieval/service.js";
import { loadTermDictionaryFromCwd } from "../../retrieval/terms.js";
import { loadConfig } from "../../shared/config.js";
import { newId } from "../../shared/ids.js";

export interface McpCommandOptions {
  cwd: string;
  version?: string;
}

/**
 * Serves the search and knowledge tools over stdio for MCP clients. The
 * scope is resolved from local config, never from tool arguments.
 */
export async function runMcp(options: McpCommandOptions): Promise<void> {
  const config = loadConfig(options.cwd);
  if (!config.organizationId || !config.repositoryId) {
    throw new Error("schnee.config.json must set organizationId and repositoryId");
  }
  const databasePath = join(options.cwd, ".schnee", "local", "schnee.db");
  if (!existsSync(databasePath)) {
    throw new Error(`database not found: ${databasePath} (run schnee init)`);
  }
  const db = openDatabase(databasePath);
  try {
    migrate(db);
    // Only an active configuration changes the plan; candidates fall back to
    // the fixed baseline inside selectAdaptivePlan (ADAPT-004). A corrupt
    // settings file is reported on stderr and never takes search down.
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
    const model = configuredEmbeddingModel(config, join(options.cwd, ".schnee", "local", "models"));
    const searchService = model
      ? new SearchService(engine, { model, ...configuredDenseOptions(config) })
      : undefined;
    const backend = createLocalBackend({
      db,
      engine,
      recordUsage: true,
      sessionId: newId("ses"),
      budgetTokens: config.retrieval.budgetTokens,
      maxEventPayloadBytes: config.learning.maxEventPayloadBytes,
      ...(searchService ? { searchService } : {}),
      scopeKey: `${config.organizationId}__${config.repositoryId}`,
    });
    const server = createMcpServer({
      backend,
      serverInfo: { name: "schneelearning", version: options.version ?? "0.0.0" },
    });
    await runStdioServer(server, process.stdin, process.stdout);
  } finally {
    db.close();
  }
}

import type { DatabaseSync } from "node:sqlite";
import type { SearchEngine } from "../retrieval/engine.js";
import type { SearchService } from "../retrieval/service.js";
import { recordSearchUsage, searchUsageSample } from "../retrieval/usage.js";
import type { McpBackend, McpKnowledge, McpSearchHit } from "./server.js";

export interface LocalBackendOptions {
  db: DatabaseSync;
  engine: SearchEngine;
  /** When present, queries may use the dense arm (with lexical fallback). */
  searchService?: SearchService;
  /** Resolved from the Principal's grants by the caller, never from tool args. */
  scopeKey: string;
  /** Records a retrieval.search event per search (metadata only, no query text). */
  recordUsage?: boolean;
  /** Session recorded in usage events; MCP has no per-conversation identity. */
  sessionId?: string;
  /** Context budget recorded with the usage sample. */
  budgetTokens?: number;
  /** LEARN-014: max serialized event payload size in UTF-8 bytes for usage events. */
  maxEventPayloadBytes?: number;
  now?: () => string;
}

/**
 * MCP backend over the local index. Both tools enforce scope and validity:
 * search through the engine's visibility filter, reads through the same
 * conditions in SQL.
 */
export function createLocalBackend(options: LocalBackendOptions): McpBackend {
  const now = options.now ?? (() => new Date().toISOString());
  return {
    async search({ query, limit }) {
      const searchOptions = {
        scopeKey: options.scopeKey,
        limit,
        ...(options.budgetTokens !== undefined ? { budgetTokens: options.budgetTokens } : {}),
      };
      const response = options.searchService
        ? await options.searchService.search(query, searchOptions)
        : options.engine.search(query, searchOptions);
      if (options.recordUsage === true) {
        try {
          const result = recordSearchUsage(
            options.db,
            searchUsageSample(response, {
              scopeKey: options.scopeKey,
              at: now(),
              ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
              ...(options.budgetTokens !== undefined ? { budgetTokens: options.budgetTokens } : {}),
            }),
            {
              client: "system",
              ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
            },
            options.maxEventPayloadBytes !== undefined
              ? { maxPayloadBytes: options.maxEventPayloadBytes }
              : undefined,
          );
          if (result.status === "conflict") {
            console.error("usage: a different search was recorded for the same key");
          }
        } catch (error) {
          // The usage log must never take search down.
          console.error(
            `usage: could not record search (${error instanceof Error ? error.message : String(error)})`,
          );
        }
      }
      const hits: McpSearchHit[] = response.hits.map((hit) => ({
        documentId: hit.documentId,
        title: hit.snippet,
        snippet: hit.snippet,
        score: hit.fusedScore,
      }));
      return { hits, noAnswer: response.noAnswer };
    },
    async getKnowledge(id): Promise<McpKnowledge | null> {
      // doc_bm25.id is UNINDEXED: resolve the FTS row through the id->rowid map
      // so this join does not scan the whole FTS index.
      const row = options.db
        .prepare(
          `SELECT m.id AS id, m.kind AS kind, m.title AS title, b.body AS body
           FROM doc_meta m
           LEFT JOIN doc_bm25 b ON b.rowid = (SELECT fts_rowid FROM doc_bm25_map WHERE id = m.id)
           WHERE m.id = ? AND m.scope_key = ? AND m.status = 'active' AND m.revoked = 0
             AND (m.expires_at IS NULL OR m.expires_at > ?)`,
        )
        .get(id, options.scopeKey, now()) as
        | { id: string; kind: string; title: string; body: string | null }
        | undefined;
      return row ? { id: row.id, title: row.title, text: row.body ?? "", kind: row.kind } : null;
    },
  };
}

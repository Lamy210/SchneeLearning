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
  /** Client name stored in usage events. */
  clientId?: string;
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
      const response = options.searchService
        ? await options.searchService.search(query, { scopeKey: options.scopeKey, limit })
        : options.engine.search(query, { scopeKey: options.scopeKey, limit });
      if (options.recordUsage === true) {
        recordSearchUsage(
          options.db,
          searchUsageSample(response, { scopeKey: options.scopeKey, at: now() }),
          { client: options.clientId ?? "mcp" },
        );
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

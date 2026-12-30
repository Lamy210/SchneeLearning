import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { type AppendEventOptions, type AppendResult, appendEvent } from "../memory/local/events.js";
import { canonicalJson, sha256 } from "../shared/hash.js";
import type { SearchResponse } from "./engine.js";

/** Event type of one search usage record (an extension type; learning ignores it). */
export const SEARCH_USAGE_EVENT_TYPE = "retrieval.search";

/** Stored payload shape; rows are validated on read. */
const searchUsagePayloadSchema = z.object({
  queryHash: z.string(),
  hitIds: z.array(z.string()),
  hits: z.number().int().nonnegative(),
  noAnswer: z.boolean(),
  truncated: z.boolean(),
  tokensUsed: z.number().nonnegative(),
  budgetTokens: z.number().positive().optional(),
  arms: z.array(z.string()),
  degraded: z.array(z.string()),
});

/**
 * Search usage for effectiveness measurement (RET-011): the knowledge ids,
 * session and budget that a search bound, never the query text or any content
 * (AN-003). `queryHash` is an unsalted sha256, so it groups repeated queries
 * but does not hide low-entropy ones - it is metadata, not anonymization.
 */
export interface SearchUsageSample {
  scopeKey: string;
  at: string;
  queryHash: string;
  sessionId?: string;
  hitIds: string[];
  hits: number;
  noAnswer: boolean;
  truncated: boolean;
  tokensUsed: number;
  budgetTokens?: number;
  arms: string[];
  degraded: string[];
}

export interface SearchUsageOptions {
  scopeKey: string;
  at?: string;
  sessionId?: string;
  budgetTokens?: number;
}

/** Builds the usage sample of one search. */
export function searchUsageSample(
  response: SearchResponse,
  options: SearchUsageOptions,
): SearchUsageSample {
  return {
    scopeKey: options.scopeKey,
    at: options.at ?? new Date().toISOString(),
    queryHash: sha256(response.query),
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    hitIds: response.hits.map((hit) => hit.documentId),
    hits: response.hits.length,
    noAnswer: response.noAnswer,
    truncated: response.truncated,
    tokensUsed: response.tokensUsed,
    ...(options.budgetTokens !== undefined ? { budgetTokens: options.budgetTokens } : {}),
    arms: [...response.plan.arms].sort(),
    degraded: [...response.plan.degraded].sort(),
  };
}

export interface RecordSearchUsageOptions {
  /** Client that ran the search; must be a contract client ("system" for the MCP server). */
  client: string;
  sessionId?: string;
}

/**
 * Appends one `retrieval.search` event. The payload is the metadata sample
 * (no user text), and the event key makes a retried identical record a
 * duplicate instead of a second row.
 */
export function recordSearchUsage(
  db: DatabaseSync,
  sample: SearchUsageSample,
  options: RecordSearchUsageOptions,
  appendOptions?: AppendEventOptions,
): AppendResult {
  const sessionId = sample.sessionId ?? options.sessionId;
  const contentHash = sha256(
    canonicalJson({
      queryHash: sample.queryHash,
      sessionId: sessionId ?? null,
      hitIds: sample.hitIds,
      hits: sample.hits,
      noAnswer: sample.noAnswer,
      truncated: sample.truncated,
      tokensUsed: sample.tokensUsed,
      budgetTokens: sample.budgetTokens ?? null,
      arms: sample.arms,
      degraded: sample.degraded,
    }),
  );
  return appendEvent(
    db,
    {
      type: SEARCH_USAGE_EVENT_TYPE,
      source: { client: options.client },
      ...(sessionId !== undefined ? { sessionId } : {}),
      scopeKey: sample.scopeKey,
      trust: "T1",
      occurredAt: sample.at,
      externalId: [
        sample.queryHash,
        sample.at,
        sample.hits,
        sample.noAnswer ? 1 : 0,
        sample.truncated ? 1 : 0,
      ].join(":"),
      contentHash,
      payload: {
        queryHash: sample.queryHash,
        hitIds: sample.hitIds,
        hits: sample.hits,
        noAnswer: sample.noAnswer,
        truncated: sample.truncated,
        tokensUsed: sample.tokensUsed,
        ...(sample.budgetTokens !== undefined ? { budgetTokens: sample.budgetTokens } : {}),
        arms: sample.arms,
        degraded: sample.degraded,
      },
      // Metadata derived from the query (hash, ids, counts): no text is stored,
      // so no detector applies. The source query may itself be D2; this record is D1.
      redaction: { applied: false, detectors: [], fields: [], classification: "D1" },
    },
    appendOptions,
  );
}

export interface ReadSearchUsageFilter {
  scopeKey: string;
  from: string;
  to: string;
}

/** Reads recorded usage samples of a period, for analytics (oldest first). */
export function readSearchUsage(
  db: DatabaseSync,
  filter: ReadSearchUsageFilter,
): SearchUsageSample[] {
  const rows = db
    .prepare(
      `SELECT session_id, occurred_at, payload FROM events
       WHERE type = ? AND scope_key = ? AND occurred_at >= ? AND occurred_at < ?
       ORDER BY occurred_at, id`,
    )
    .all(SEARCH_USAGE_EVENT_TYPE, filter.scopeKey, filter.from, filter.to) as {
    session_id: string | null;
    occurred_at: string;
    payload: string;
  }[];
  return rows.map((row) => {
    const payload = searchUsagePayloadSchema.parse(JSON.parse(row.payload));
    return {
      scopeKey: filter.scopeKey,
      at: row.occurred_at,
      queryHash: payload.queryHash,
      ...(row.session_id !== null ? { sessionId: row.session_id } : {}),
      hitIds: payload.hitIds,
      hits: payload.hits,
      noAnswer: payload.noAnswer,
      truncated: payload.truncated,
      tokensUsed: payload.tokensUsed,
      ...(payload.budgetTokens !== undefined ? { budgetTokens: payload.budgetTokens } : {}),
      arms: payload.arms,
      degraded: payload.degraded,
    };
  });
}

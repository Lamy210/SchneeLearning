import type { DatabaseSync } from "node:sqlite";
import { type AppendResult, appendEvent } from "../memory/local/events.js";
import { canonicalJson, sha256 } from "../shared/hash.js";
import type { SearchResponse } from "./engine.js";

/** Event type of one search usage record. */
export const SEARCH_USAGE_EVENT_TYPE = "retrieval.search";

/**
 * Search usage for analytics (AN-003): counts and metadata only. The query
 * text is never stored - only its hash - and no hit content is included.
 */
export interface SearchUsageSample {
  scopeKey: string;
  at: string;
  queryHash: string;
  hits: number;
  noAnswer: boolean;
  truncated: boolean;
  arms: string[];
  degraded: string[];
}

export interface SearchUsageOptions {
  scopeKey: string;
  at?: string;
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
    hits: response.hits.length,
    noAnswer: response.noAnswer,
    truncated: response.truncated,
    arms: [...response.plan.arms].sort(),
    degraded: [...response.plan.degraded].sort(),
  };
}

export interface RecordSearchUsageOptions {
  /** Client that ran the search (e.g. "mcp"). */
  client: string;
  sessionId?: string;
}

/**
 * Appends one `retrieval.search` event. The payload is the metadata sample
 * (D1: no user text), and the event key makes a repeated identical sample a
 * duplicate instead of a second row.
 */
export function recordSearchUsage(
  db: DatabaseSync,
  sample: SearchUsageSample,
  options: RecordSearchUsageOptions,
): AppendResult {
  return appendEvent(db, {
    type: SEARCH_USAGE_EVENT_TYPE,
    source: { client: options.client },
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    scopeKey: sample.scopeKey,
    trust: "T1",
    occurredAt: sample.at,
    externalId: `${sample.queryHash}:${sample.at}`,
    contentHash: sha256(canonicalJson(sample)),
    payload: {
      queryHash: sample.queryHash,
      hits: sample.hits,
      noAnswer: sample.noAnswer,
      truncated: sample.truncated,
      arms: sample.arms,
      degraded: sample.degraded,
    },
    redaction: { applied: false, detectors: [], fields: [], classification: "D1" },
  });
}

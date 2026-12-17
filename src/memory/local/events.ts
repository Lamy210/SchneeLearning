import type { DatabaseSync } from "node:sqlite";
import { canonicalEventKey } from "../../shared/event-key.js";
import { newId } from "../../shared/ids.js";

export interface RedactionReport {
  applied: boolean;
  detectors: string[];
  fields: string[];
  classification: "D0" | "D1" | "D2";
}

export interface AppendEventInput {
  type: string;
  source: { client: string; clientInstanceId?: string };
  sessionId?: string;
  scopeKey: string;
  trust: "T0" | "T1" | "T2" | "T3";
  occurredAt: string;
  externalId?: string;
  contentHash: string;
  payload: unknown;
  redaction: RedactionReport;
}

export interface StoredEvent {
  id: string;
  eventKey: string;
  type: string;
  sessionId?: string;
  scopeKey: string;
  trust: string;
  occurredAt: string;
  recordedAt: string;
  contentHash: string;
  payload: unknown;
  redaction: RedactionReport;
}

export type AppendResult =
  | { status: "inserted"; event: StoredEvent }
  | { status: "duplicate"; event: StoredEvent }
  | { status: "conflict"; event: StoredEvent };

interface EventRow {
  id: string;
  event_key: string;
  type: string;
  session_id: string | null;
  scope_key: string;
  trust: string;
  occurred_at: string;
  recorded_at: string;
  content_hash: string;
  payload: string;
  redaction: string;
}

function toEvent(row: EventRow): StoredEvent {
  return {
    id: row.id,
    eventKey: row.event_key,
    type: row.type,
    ...(row.session_id !== null ? { sessionId: row.session_id } : {}),
    scopeKey: row.scope_key,
    trust: row.trust,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
    contentHash: row.content_hash,
    payload: JSON.parse(row.payload) as unknown,
    redaction: JSON.parse(row.redaction) as RedactionReport,
  };
}

/**
 * Append-only event write. A repeated event_key with the same content is a
 * duplicate; the same key with different content is a conflict and is kept
 * for review (never silently dropped).
 */
export function appendEvent(db: DatabaseSync, input: AppendEventInput): AppendResult {
  const eventKey = canonicalEventKey({
    client: input.source.client,
    ...(input.source.clientInstanceId ? { clientInstanceId: input.source.clientInstanceId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    type: input.type,
    ...(input.externalId ? { externalId: input.externalId } : {}),
    occurredAt: input.occurredAt,
    contentHash: input.contentHash,
  });

  const existing = db.prepare("SELECT * FROM events WHERE event_key = ?").get(eventKey) as
    | EventRow
    | undefined;
  if (existing) {
    return {
      status: existing.content_hash === input.contentHash ? "duplicate" : "conflict",
      event: toEvent(existing),
    };
  }

  const id = newId("ev");
  const recordedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO events (id, event_key, type, session_id, scope_key, trust, occurred_at, recorded_at, content_hash, payload, redaction)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    eventKey,
    input.type,
    input.sessionId ?? null,
    input.scopeKey,
    input.trust,
    input.occurredAt,
    recordedAt,
    input.contentHash,
    JSON.stringify(input.payload),
    JSON.stringify(input.redaction),
  );

  return {
    status: "inserted",
    event: {
      id,
      eventKey,
      type: input.type,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      scopeKey: input.scopeKey,
      trust: input.trust,
      occurredAt: input.occurredAt,
      recordedAt,
      contentHash: input.contentHash,
      payload: input.payload,
      redaction: input.redaction,
    },
  };
}

export function countEvents(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS count FROM events").get() as { count: number };
  return row.count;
}

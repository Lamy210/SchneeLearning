import type { DatabaseSync } from "node:sqlite";
import { canonicalEventKey } from "../../shared/event-key.js";
import { newId } from "../../shared/ids.js";
import type { RedactionReport } from "../../shared/schemas.js";
import { withTransaction } from "./db.js";
import { type EnqueueJobInput, enqueueJob } from "./jobs.js";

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
  const result = db
    .prepare(
      `INSERT INTO events (id, event_key, type, session_id, scope_key, trust, occurred_at, recorded_at, content_hash, payload, redaction)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(event_key) DO NOTHING`,
    )
    .run(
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
  if (Number(result.changes) === 0) {
    const row = db.prepare("SELECT * FROM events WHERE event_key = ?").get(eventKey) as unknown as
      | EventRow
      | undefined;
    if (!row) throw new Error("event missing after conflict");
    return {
      status: row.content_hash === input.contentHash ? "duplicate" : "conflict",
      event: toEvent(row),
    };
  }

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

/** Event write and its derived job in one transaction (Outbox). */
export function appendEventWithJob(
  db: DatabaseSync,
  event: AppendEventInput,
  job: EnqueueJobInput,
): { event: AppendResult; job: { id: string; created: boolean } } {
  return withTransaction(db, () => {
    const appended = appendEvent(db, event);
    const enqueued = enqueueJob(db, job);
    return { event: appended, job: enqueued };
  });
}

export function countEvents(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS count FROM events").get() as { count: number };
  return row.count;
}

export function getEventByKey(db: DatabaseSync, eventKey: string): StoredEvent | undefined {
  const row = db.prepare("SELECT * FROM events WHERE event_key = ?").get(eventKey) as
    | EventRow
    | undefined;
  return row ? toEvent(row) : undefined;
}

export function listEventsForSession(
  db: DatabaseSync,
  sessionId: string,
  options: { limit?: number } = {},
): StoredEvent[] {
  const limit = options.limit ?? 500;
  const rows = db
    .prepare(`SELECT * FROM events WHERE session_id = ? ORDER BY occurred_at ASC, id ASC LIMIT ?`)
    .all(sessionId, limit) as unknown as EventRow[];
  return rows.map(toEvent);
}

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

/** LEARN-014: payload size cap, default 1MB, configurable per call. */
export const DEFAULT_MAX_EVENT_PAYLOAD_BYTES = 1024 * 1024;

export interface AppendEventOptions {
  /** Maximum serialized payload size in UTF-8 bytes (LEARN-014). */
  maxPayloadBytes?: number;
}

/** Marker stored instead of an oversized payload; records the truncation fact. */
export interface TruncatedPayload {
  truncated: true;
  originalBytes: number;
  limitBytes: number;
  preview: string;
}

const PREVIEW_BYTES = 4096;

function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/**
 * Caps the serialized payload at the configured byte limit. The preview is cut
 * on a code-point boundary so it never ends mid-character. content_hash and
 * event_key keep their input values: identity for duplicate delivery must not
 * change when storage truncates (LEARN-012/014).
 */
function capPayload(payload: unknown, limitBytes: number): { value: unknown; json: string } {
  const json = JSON.stringify(payload);
  if (utf8Bytes(json) <= limitBytes) return { value: payload, json };
  const buffer = Buffer.from(json, "utf8");
  let end = Math.min(PREVIEW_BYTES, buffer.length);
  // Back off continuation bytes (10xxxxxx) to land on a code-point boundary.
  while (end > 0 && ((buffer[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  const marker: TruncatedPayload = {
    truncated: true,
    originalBytes: buffer.length,
    limitBytes,
    preview: buffer.subarray(0, end).toString("utf8"),
  };
  return { value: marker, json: JSON.stringify(marker) };
}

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
export function appendEvent(
  db: DatabaseSync,
  input: AppendEventInput,
  options: AppendEventOptions = {},
): AppendResult {
  const limitBytes = options.maxPayloadBytes ?? DEFAULT_MAX_EVENT_PAYLOAD_BYTES;
  if (!Number.isInteger(limitBytes) || limitBytes < 1) {
    throw new Error(`maxPayloadBytes must be a positive integer, got ${limitBytes}`);
  }
  const capped = capPayload(input.payload, limitBytes);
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
      capped.json,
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
      payload: capped.value,
      redaction: input.redaction,
    },
  };
}

/** Event write and its derived job in one transaction (Outbox). */
export function appendEventWithJob(
  db: DatabaseSync,
  event: AppendEventInput,
  job: EnqueueJobInput,
  options: AppendEventOptions = {},
): { event: AppendResult; job: { id: string; created: boolean } } {
  return withTransaction(db, () => {
    const appended = appendEvent(db, event, options);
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

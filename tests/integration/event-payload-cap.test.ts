import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import {
  appendEvent,
  DEFAULT_MAX_EVENT_PAYLOAD_BYTES,
  getEventByKey,
  type TruncatedPayload,
} from "../../src/memory/local/events.js";

let db: DatabaseSync;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
});

afterEach(() => {
  db.close();
});

const baseInput = {
  type: "prompt.submitted",
  source: { client: "test-client" },
  sessionId: "ses-cap",
  scopeKey: "org__repo",
  trust: "T1" as const,
  occurredAt: "2026-12-30T00:00:00.000Z",
  externalId: "ext-cap",
  contentHash: "a".repeat(64),
  redaction: { applied: false, detectors: [], fields: [], classification: "D1" as const },
};

describe("event payload cap (LEARN-014)", () => {
  it("passes through payloads under the limit unchanged", () => {
    const payload = { text: "small payload" };
    const result = appendEvent(db, { ...baseInput, payload });
    expect(result.status).toBe("inserted");
    if (result.status === "inserted") {
      expect(result.event.payload).toEqual(payload);
    }
  });

  it("replaces oversized payloads with a truncation marker", () => {
    // Create a payload that exceeds 100 bytes when serialized
    const payload = { data: "x".repeat(200) };
    const result = appendEvent(db, { ...baseInput, payload }, { maxPayloadBytes: 100 });
    expect(result.status).toBe("inserted");
    if (result.status === "inserted") {
      const stored = result.event.payload as TruncatedPayload;
      expect(stored.truncated).toBe(true);
      expect(stored.originalBytes).toBeGreaterThan(100);
      expect(stored.limitBytes).toBe(100);
      expect(typeof stored.preview).toBe("string");
      expect(stored.preview.length).toBeLessThanOrEqual(4096);
    }
  });

  it("preserves contentHash and eventKey when payload is truncated", () => {
    const payload = { data: "y".repeat(200) };
    const result = appendEvent(db, { ...baseInput, payload }, { maxPayloadBytes: 100 });
    expect(result.status).toBe("inserted");
    if (result.status === "inserted") {
      expect(result.event.contentHash).toBe(baseInput.contentHash);
      // Retrieve from DB to verify stored event_key matches
      const stored = getEventByKey(db, result.event.eventKey);
      expect(stored).toBeDefined();
      expect(stored?.contentHash).toBe(baseInput.contentHash);
    }
  });

  it("treats duplicate oversized payloads as duplicates (identity survives truncation)", () => {
    const payload = { data: "z".repeat(200) };
    const first = appendEvent(db, { ...baseInput, payload }, { maxPayloadBytes: 100 });
    const second = appendEvent(db, { ...baseInput, payload }, { maxPayloadBytes: 100 });
    expect(first.status).toBe("inserted");
    expect(second.status).toBe("duplicate");
  });

  it("throws when maxPayloadBytes is less than 1", () => {
    expect(() =>
      appendEvent(db, { ...baseInput, payload: { text: "ok" } }, { maxPayloadBytes: 0 }),
    ).toThrow(/maxPayloadBytes must be a positive integer/);
  });

  it("accepts payload at exactly the byte limit without truncation", () => {
    // Build a payload whose JSON serialization is exactly known
    const payload = { v: "ab" }; // {"v":"ab"} = 10 bytes
    const jsonBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    const result = appendEvent(db, { ...baseInput, payload }, { maxPayloadBytes: jsonBytes });
    expect(result.status).toBe("inserted");
    if (result.status === "inserted") {
      // Should NOT be truncated since it fits exactly
      expect((result.event.payload as TruncatedPayload).truncated).toBeUndefined();
      expect(result.event.payload).toEqual(payload);
    }
  });

  it("defaults to DEFAULT_MAX_EVENT_PAYLOAD_BYTES when no option is given", () => {
    expect(DEFAULT_MAX_EVENT_PAYLOAD_BYTES).toBe(1024 * 1024);
    // A small payload should pass through with default limit
    const payload = { text: "default limit test" };
    const result = appendEvent(db, { ...baseInput, payload });
    expect(result.status).toBe("inserted");
    if (result.status === "inserted") {
      expect(result.event.payload).toEqual(payload);
    }
  });
});

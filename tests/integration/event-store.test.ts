import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { appendEvent, countEvents } from "../../src/memory/local/events.js";

let db: DatabaseSync;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
});

afterEach(() => {
  db.close();
});

const input = {
  type: "prompt.submitted",
  source: { client: "claude-code", clientInstanceId: "inst-1" },
  sessionId: "ses-1",
  scopeKey: "org-a__repo-a",
  trust: "T1" as const,
  occurredAt: "2026-12-18T00:00:00.000Z",
  externalId: "ext-1",
  contentHash: "a".repeat(64),
  payload: { text: "hello" },
  redaction: { applied: false, detectors: [], fields: [], classification: "D1" as const },
};

describe("event store", () => {
  it("appends an event", () => {
    const result = appendEvent(db, input);
    expect(result.status).toBe("inserted");
    expect(countEvents(db)).toBe(1);
  });

  it("treats the same content as a duplicate", () => {
    appendEvent(db, input);
    const result = appendEvent(db, input);
    expect(result.status).toBe("duplicate");
    expect(countEvents(db)).toBe(1);
  });

  it("records the same key with different content as a conflict", () => {
    appendEvent(db, input);
    const result = appendEvent(db, { ...input, contentHash: "b".repeat(64) });
    expect(result.status).toBe("conflict");
    expect(countEvents(db)).toBe(1);
  });

  it("treats different sessions as different events", () => {
    appendEvent(db, input);
    appendEvent(db, { ...input, sessionId: "ses-2" });
    expect(countEvents(db)).toBe(2);
  });
});

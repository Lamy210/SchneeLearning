import { describe, expect, it } from "vitest";
import { canonicalEventKey } from "../../src/shared/event-key.js";

const base = {
  client: "claude-code",
  clientInstanceId: "inst-1",
  sessionId: "ses-1",
  type: "tool.completed",
  occurredAt: "2026-12-18T00:00:00.000Z",
  contentHash: "a".repeat(64),
};

describe("canonicalEventKey", () => {
  it("is deterministic", () => {
    expect(canonicalEventKey(base)).toBe(canonicalEventKey({ ...base }));
  });

  it("includes the event type even when externalId is present", () => {
    const one = canonicalEventKey({ ...base, externalId: "e1" });
    const two = canonicalEventKey({ ...base, type: "tool.failed", externalId: "e1" });
    expect(one).not.toBe(two);
  });

  it("distinguishes client instances and sessions", () => {
    const one = canonicalEventKey(base);
    expect(canonicalEventKey({ ...base, clientInstanceId: "inst-2" })).not.toBe(one);
    expect(canonicalEventKey({ ...base, sessionId: "ses-2" })).not.toBe(one);
  });

  it("falls back to time and content when externalId is absent", () => {
    const one = canonicalEventKey(base);
    expect(canonicalEventKey({ ...base, contentHash: "b".repeat(64) })).not.toBe(one);
    expect(canonicalEventKey({ ...base, occurredAt: "2026-12-18T00:00:01.000Z" })).not.toBe(one);
  });
});

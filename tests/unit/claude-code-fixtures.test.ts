import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createClaudeCodeAdapter } from "../../src/connect/claude-code/adapter.js";

const NOW = "2026-12-18T00:00:00.000Z";
const SCOPE = "org-a__repo-a";

interface Fixture {
  sessionId: string;
  hooks: {
    input: Record<string, unknown>;
    expected: { type: string; payload: Record<string, unknown>; trust?: string } | null;
  }[];
}

const FIXTURE = JSON.parse(
  readFileSync(new URL("../fixtures/claude-code/hooks.json", import.meta.url), "utf8"),
) as Fixture;

describe("Claude Code fixture replay (CLNT-CC golden)", () => {
  it("normalizes every documented hook exactly as the fixture expects", () => {
    const adapter = createClaudeCodeAdapter({
      scopeKey: SCOPE,
      sessionId: FIXTURE.sessionId,
      now: () => NOW,
    });
    for (const { input, expected } of FIXTURE.hooks) {
      const event = adapter.events.normalize(input);
      const label = String(input.hook_event_name);
      if (expected === null) {
        expect(event, label).toBeNull();
        continue;
      }
      expect(event, label).not.toBeNull();
      expect(event?.type, label).toBe(expected.type);
      expect(event?.payload, label).toEqual(expected.payload);
      expect(event?.scopeKey, label).toBe(SCOPE);
      expect(event?.occurredAt, label).toBe(NOW);
      expect(event?.source, label).toEqual({ client: "claude-code" });
      if (expected.trust !== undefined) expect(event?.trust, label).toBe(expected.trust);
    }
  });
});

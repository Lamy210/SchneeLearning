import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createClaudeCodeAdapter,
  type HookRuntime,
  handleClaudeCodeHook,
} from "../../src/connect/claude-code/adapter.js";
import type { AppendEventInput } from "../../src/memory/local/events.js";
import type { EnqueueJobInput } from "../../src/memory/local/jobs.js";

const NOW = "2026-12-18T00:00:00.000Z";
const SCOPE = "org-a__repo-a";

interface Fixture {
  sessionId: string;
  hooks: {
    input: Record<string, unknown>;
    expected: {
      type: string;
      trust: string;
      sessionId?: string;
      externalId?: string;
      payload: Record<string, unknown>;
    } | null;
  }[];
  checkpoints: { input: Record<string, unknown>; phase: "pre" | "post" }[];
}

const FIXTURE = JSON.parse(
  readFileSync(new URL("../fixtures/claude-code/hooks.json", import.meta.url), "utf8"),
) as Fixture;

function adapter() {
  return createClaudeCodeAdapter({
    scopeKey: SCOPE,
    sessionId: FIXTURE.sessionId,
    now: () => NOW,
  });
}

describe("Claude Code fixture replay (CLNT-CC golden)", () => {
  it("normalizes every documented hook exactly as the fixture expects", () => {
    const client = adapter();
    for (const { input, expected } of FIXTURE.hooks) {
      const event = client.events.normalize(input);
      const label = String(input.hook_event_name);
      if (expected === null) {
        expect(event, label).toBeNull();
        continue;
      }
      expect(event, label).not.toBeNull();
      expect(event?.type, label).toBe(expected.type);
      expect(event?.trust, label).toBe(expected.trust);
      expect(event?.payload, label).toEqual(expected.payload);
      expect(event?.sessionId, label).toBe(expected.sessionId ?? FIXTURE.sessionId);
      expect(event?.externalId, label).toBe(expected.externalId);
      expect(event?.scopeKey, label).toBe(SCOPE);
      expect(event?.occurredAt, label).toBe(NOW);
      expect(event?.source, label).toEqual({ client: "claude-code" });
    }
  });

  it("registers compaction as checkpoint jobs, never as events", () => {
    const client = adapter();
    for (const { input, phase } of FIXTURE.checkpoints) {
      const jobs: EnqueueJobInput[] = [];
      const runtime: HookRuntime = {
        appendEventWithJob(_event: AppendEventInput, _job: EnqueueJobInput) {
          throw new Error("compaction must not append an event");
        },
        enqueueJob(job) {
          jobs.push(job);
          return { id: "job", created: true };
        },
      };
      const outcome = handleClaudeCodeHook(client, input, runtime);
      expect(outcome.handled).toBe(true);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.type).toBe("session.checkpoint");
      expect(jobs[0]?.payload).toEqual({ phase, sessionId: FIXTURE.sessionId });
    }
  });
});

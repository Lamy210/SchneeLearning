import { describe, expect, it } from "vitest";
import {
  type ClaudeCodeAdapterOptions,
  createClaudeCodeAdapter,
  type HookRuntime,
  handleClaudeCodeHook,
} from "../../src/connect/claude-code/adapter.js";
import type { AppendEventInput } from "../../src/memory/local/events.js";
import type { EnqueueJobInput } from "../../src/memory/local/jobs.js";

const NOW = "2026-12-18T00:00:00.000Z";

function adapter(overrides: Partial<ClaudeCodeAdapterOptions> = {}) {
  return createClaudeCodeAdapter({
    scopeKey: "org-a__repo-a",
    now: () => NOW,
    sessionId: "s1",
    ...overrides,
  });
}

function createRuntime(overrides: Partial<HookRuntime> = {}) {
  const events: AppendEventInput[] = [];
  const jobs: EnqueueJobInput[] = [];
  const base: HookRuntime = {
    appendEventWithJob(event, job) {
      events.push(event);
      jobs.push(job);
      return {
        event: { status: "inserted", event: { eventKey: "key" } },
        job: { id: "job", created: true },
      };
    },
    enqueueJob(job) {
      jobs.push(job);
      return { id: "job", created: true };
    },
    ...overrides,
  };
  return { runtime: base, events, jobs };
}

describe("Claude Code adapter", () => {
  it("normalizes a submitted prompt", () => {
    const event = adapter().events.normalize({
      hook_event_name: "UserPromptSubmit",
      session_id: "s1",
      prompt: "この関数を説明して",
    });
    expect(event).toEqual(
      expect.objectContaining({
        type: "prompt.submitted",
        sessionId: "s1",
        scopeKey: "org-a__repo-a",
        trust: "T1",
        occurredAt: NOW,
        payload: { text: "この関数を説明して" },
        source: { client: "claude-code" },
      }),
    );
  });

  it("normalizes successful and failed tool use", () => {
    const completed = adapter().events.normalize({
      hook_event_name: "PostToolUse",
      session_id: "s1",
      tool_name: "Edit",
      tool_input: { file_path: "src/a.ts" },
    });
    expect(completed?.payload).toEqual({ tool: "edit", files: ["src/a.ts"] });

    const failed = adapter().events.normalize({
      hook_event_name: "PostToolUseFailure",
      session_id: "s1",
      tool_name: "Bash",
      tool_input: { command: "bun test" },
      error: "exit 1",
    });
    expect(failed?.payload).toEqual({ tool: "bash", command: "bun test", error: "exit 1" });
  });

  it("normalizes session and agent events", () => {
    expect(
      adapter().events.normalize({ hook_event_name: "SessionStart", source: "startup" })?.payload,
    ).toEqual({
      source: "startup",
    });
    expect(adapter().events.normalize({ hook_event_name: "Stop" })?.type).toBe("agent.response");
    expect(
      adapter().events.normalize({ hook_event_name: "SessionEnd", reason: "exit" })?.payload,
    ).toEqual({
      reason: "exit",
    });
  });

  it("ignores unknown hooks without throwing", () => {
    expect(adapter().events.normalize({ hook_event_name: "SomethingNew" })).toBeNull();
    expect(adapter().events.normalize("not an object")).toBeNull();
    expect(adapter().events.normalize({})).toBeNull();
  });

  it("scrubs credentials before persisting and records the detector", () => {
    const event = adapter().events.normalize({
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: {
        command: 'curl -H "Authorization: Bearer abcdef123456" && echo sk-1234567890abcdef',
      },
    });
    const payload = event?.payload as { command?: string } | undefined;
    const command = payload?.command ?? "";
    expect(command).not.toContain("abcdef123456");
    expect(command).not.toContain("sk-1234567890abcdef");
    expect(event?.redaction.applied).toBe(true);
    expect(event?.redaction.detectors).toContain("adapter-secret-scrub");
  });
});

describe("Claude Code hook handler", () => {
  it("appends the event and enqueues an ingest job", () => {
    const { runtime, events, jobs } = createRuntime();
    const outcome = handleClaudeCodeHook(
      adapter(),
      { hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "hello" },
      runtime,
    );
    expect(outcome).toEqual(
      expect.objectContaining({
        handled: true,
        eventType: "prompt.submitted",
        jobType: "learning.ingest",
      }),
    );
    expect(events).toHaveLength(1);
    expect(jobs[0]?.idempotencyKey).toMatch(/^ingest:[a-f0-9]{64}$/);
  });

  it("registers a checkpoint job for compaction instead of an event", () => {
    const { runtime, events, jobs } = createRuntime();
    const outcome = handleClaudeCodeHook(
      adapter(),
      { hook_event_name: "PreCompact", session_id: "s1", trigger: "auto" },
      runtime,
    );
    expect(outcome).toEqual(
      expect.objectContaining({ handled: true, jobType: "session.checkpoint" }),
    );
    expect(events).toHaveLength(0);
    expect(jobs[0]?.payload).toEqual({ phase: "pre", sessionId: "s1" });
  });

  it("derives a stable idempotency key for repeated deliveries", () => {
    const raw = { hook_event_name: "PreCompact", session_id: "s1", trigger: "auto" };
    const first = createRuntime();
    const second = createRuntime();
    handleClaudeCodeHook(adapter(), raw, first.runtime);
    handleClaudeCodeHook(adapter(), raw, second.runtime);
    expect(first.jobs[0]?.idempotencyKey).toBe(second.jobs[0]?.idempotencyKey);
  });

  it("warns and continues for unknown hooks", () => {
    const warnings: string[] = [];
    const { runtime, events } = createRuntime({ warn: (message) => warnings.push(message) });
    const outcome = handleClaudeCodeHook(adapter(), { hook_event_name: "NewHook" }, runtime);
    expect(outcome.handled).toBe(false);
    expect(outcome.warning).toContain("NewHook");
    expect(warnings).toHaveLength(1);
    expect(events).toHaveLength(0);
  });

  it("retries transient locks and then gives up without throwing", () => {
    let calls = 0;
    const flaky = createRuntime({
      appendEventWithJob(_event, _job) {
        calls += 1;
        if (calls < 3) throw new Error("database is locked");
        return {
          event: { status: "inserted", event: { eventKey: "key" } },
          job: { id: "job", created: true },
        };
      },
    });
    const recovered = handleClaudeCodeHook(adapter(), { hook_event_name: "Stop" }, flaky.runtime);
    expect(recovered.handled).toBe(true);
    expect(calls).toBe(3);

    const alwaysBusy = createRuntime({
      appendEventWithJob() {
        throw new Error("SQLITE_BUSY");
      },
    });
    const failed = handleClaudeCodeHook(
      adapter(),
      { hook_event_name: "Stop" },
      alwaysBusy.runtime,
      { maxAttempts: 2 },
    );
    expect(failed.handled).toBe(true);
    expect(failed.error).toContain("SQLITE_BUSY");
  });

  it("never throws for unexpected runtime errors", () => {
    const broken = createRuntime({
      appendEventWithJob() {
        throw new Error("disk full");
      },
    });
    const outcome = handleClaudeCodeHook(adapter(), { hook_event_name: "Stop" }, broken.runtime);
    expect(outcome.handled).toBe(true);
    expect(outcome.error).toBe("disk full");
  });
});

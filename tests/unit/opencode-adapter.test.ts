import { describe, expect, it } from "vitest";
import { runConformance } from "../../src/connect/conformance/kit.js";
import {
  createOpencodeAdapter,
  handleOpencodeHook,
  isKnownOpencodeMajor,
  type OpencodeAdapterOptions,
} from "../../src/connect/opencode/adapter.js";
import type { HookRuntime } from "../../src/connect/shared/hook.js";
import type { AppendEventInput } from "../../src/memory/local/events.js";
import type { EnqueueJobInput } from "../../src/memory/local/jobs.js";

const NOW = "2026-12-18T00:00:00.000Z";

function adapter(overrides: Partial<OpencodeAdapterOptions> = {}) {
  return createOpencodeAdapter({
    scopeKey: "org-a__repo-a",
    version: "1.0.0",
    now: () => NOW,
    sessionId: "s1",
    ...overrides,
  });
}

function createRuntime(overrides: Partial<HookRuntime> = {}) {
  const events: AppendEventInput[] = [];
  const jobs: EnqueueJobInput[] = [];
  const runtime: HookRuntime = {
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
  return { runtime, events, jobs };
}

describe("OpenCode adapter", () => {
  it("detects the V1/V2 majors and degrades unknown versions", async () => {
    expect(isKnownOpencodeMajor("1.4.0")).toBe(true);
    expect(isKnownOpencodeMajor("2.0.0")).toBe(true);
    expect(isKnownOpencodeMajor("9.1.0")).toBe(false);

    const known = await adapter().capabilities();
    expect(known.hooks).toContain("experimental.session.compacting");
    expect(known.warnings).toBeUndefined();

    const unknown = await adapter({ version: "9.1.0" }).capabilities();
    expect(unknown.hooks).not.toContain("experimental.session.compacting");
    expect(unknown.warnings?.[0]).toContain("9.1.0");
  });

  it("normalizes chat messages including text parts", () => {
    const direct = adapter().events.normalize({
      event: "chat.message",
      sessionID: "s1",
      text: "hello",
    });
    expect(direct?.type).toBe("prompt.submitted");
    expect(direct?.payload).toEqual({ text: "hello" });

    const parts = adapter().events.normalize({
      event: "chat.message",
      sessionID: "s1",
      parts: [
        { type: "text", text: "first" },
        { type: "text", text: "second" },
      ],
    });
    expect(parts?.payload).toEqual({ text: "first\nsecond" });
  });

  it("normalizes tool results and marks failures", () => {
    const completed = adapter().events.normalize({
      event: "tool.execute.after",
      tool: "Edit",
      args: { filePath: "src/a.ts" },
      sessionID: "s1",
    });
    expect(completed?.payload).toEqual({ tool: "edit", files: ["src/a.ts"] });

    const failed = adapter().events.normalize({
      event: "tool.execute.after",
      tool: "Bash",
      args: { command: "bun test" },
      error: "exit 1",
      sessionID: "s1",
    });
    expect(failed?.payload).toEqual({ tool: "bash", command: "bun test", error: "exit 1" });
    expect(failed?.type).toBe("tool.failed");
  });

  it("normalizes session, file and idle events", () => {
    expect(
      adapter().events.normalize({ type: "session.created", properties: { sessionID: "s1" } })
        ?.payload,
    ).toEqual({
      source: "opencode",
    });
    expect(adapter().events.normalize({ event: "file.edited", file: "src/a.ts" })?.payload).toEqual(
      {
        files: ["src/a.ts"],
      },
    );
    expect(adapter().events.normalize({ event: "session.idle", sessionID: "s1" })?.type).toBe(
      "agent.response",
    );
    expect(
      adapter().events.normalize({ event: "session.deleted", reason: "done" })?.payload,
    ).toEqual({
      reason: "done",
    });
  });

  it("ignores unknown events and permission metadata", () => {
    expect(adapter().events.normalize({ event: "brand.new" })).toBeNull();
    expect(adapter().events.normalize({ event: "permission.ask" })).toBeNull();
    expect(adapter().events.normalize(null)).toBeNull();
  });

  it("passes the shared conformance kit", async () => {
    const report = await runConformance(
      adapter({
        search: () => ({ text: "x".repeat(500), truncated: false, knowledgeIds: [] }),
        feedback: () => [
          {
            schemaVersion: 1,
            id: "dg_1",
            source: "client",
            severity: "warning",
            message: "m",
            fingerprint: "a".repeat(64),
            occurrence: { count: 1, firstSeenAt: NOW, lastSeenAt: NOW, sessions: [] },
            recurrence: "new",
            classification: "semantic-lint",
          },
        ],
      }),
    );
    expect(report.ok).toBe(true);
  });
});

describe("OpenCode hook handler", () => {
  it("appends an event and enqueues an ingest job", () => {
    const { runtime, events, jobs } = createRuntime();
    const outcome = handleOpencodeHook(
      adapter(),
      {
        event: "tool.execute.after",
        tool: "Edit",
        args: { filePath: "src/a.ts" },
        sessionID: "s1",
      },
      runtime,
    );
    expect(outcome).toEqual(
      expect.objectContaining({
        handled: true,
        eventType: "tool.completed",
        jobType: "learning.ingest",
      }),
    );
    expect(events).toHaveLength(1);
    expect(jobs[0]?.idempotencyKey).toMatch(/^ingest:[a-f0-9]{64}$/);
  });

  it("registers a checkpoint job for compaction", () => {
    const { runtime, events, jobs } = createRuntime();
    const outcome = handleOpencodeHook(
      adapter(),
      { event: "experimental.session.compacting", sessionID: "s1" },
      runtime,
    );
    expect(outcome).toEqual(
      expect.objectContaining({ handled: true, jobType: "session.checkpoint" }),
    );
    expect(events).toHaveLength(0);
    expect(jobs[0]?.payload).toEqual({ phase: "pre", sessionId: "s1" });
  });

  it("warns for unknown events and never throws", () => {
    const warnings: string[] = [];
    const { runtime } = createRuntime({ warn: (message) => warnings.push(message) });
    expect(handleOpencodeHook(adapter(), { event: "brand.new" }, runtime)).toEqual(
      expect.objectContaining({ handled: false }),
    );
    expect(warnings).toHaveLength(1);

    const broken = createRuntime({
      appendEventWithJob() {
        throw new Error("disk full");
      },
    });
    expect(() =>
      handleOpencodeHook(adapter(), { event: "session.idle" }, broken.runtime),
    ).not.toThrow();
    expect(handleOpencodeHook(adapter(), { event: "session.idle" }, broken.runtime).error).toBe(
      "disk full",
    );
  });
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CODEX_HOOKS_FILE,
  CODEX_SKILLS_DIR,
  type CodexAdapterOptions,
  createCodexAdapter,
  createCodexSkillAdapter,
  handleCodexHook,
  isKnownCodexVersion,
  MIN_HOOKS_VERSION,
} from "../../src/connect/codex/adapter.js";
import { runConformance } from "../../src/connect/conformance/kit.js";
import type { HookRuntime } from "../../src/connect/shared/hook.js";
import type { AppendEventInput } from "../../src/memory/local/events.js";
import type { EnqueueJobInput } from "../../src/memory/local/jobs.js";
import type { ApprovalBinding, SkillVersionRecord } from "../../src/skill/record.js";
import { SKILL_ENTRY_FILE, SkillRegistry, verifySkillExport } from "../../src/skill/registry.js";

const NOW = "2026-12-18T00:00:00.000Z";
const SCOPE = "org-a__repo-a";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function record(overrides: Partial<SkillVersionRecord> = {}): SkillVersionRecord {
  return {
    id: "sk_1",
    lineageId: "lin_1",
    name: "cache-fix",
    version: 1,
    status: "active",
    statusVersion: 5,
    approvalEpoch: 2,
    contentHash: "c".repeat(64),
    manifestDigest: "m".repeat(64),
    classification: "D1",
    risk: "R1",
    capabilities: [],
    scopeKey: SCOPE,
    appliesWhen: ["cache miss"],
    notAppliesWhen: [],
    requires: [],
    conflictsWith: [],
    generatedByPrincipalId: "agent-1",
    history: [],
    ...overrides,
  };
}

function approval(overrides: Partial<ApprovalBinding> = {}): ApprovalBinding {
  return {
    approvalId: "ap_1",
    subjectId: "sk_1",
    subjectVersion: 1,
    contentHash: "c".repeat(64),
    manifestDigest: "m".repeat(64),
    approvalEpoch: 2,
    risk: "R1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    approverPrincipalId: "user-1",
    approverRole: "approver",
    ...overrides,
  };
}

function adapter(overrides: Partial<CodexAdapterOptions> = {}) {
  return createCodexAdapter({
    scopeKey: "org-a__repo-a",
    version: "0.161.0",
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

describe("Codex adapter", () => {
  it("detects known versions and degrades unknown ones with a warning", async () => {
    expect(isKnownCodexVersion("0.161.0")).toBe(true);
    expect(isKnownCodexVersion("1.0.0")).toBe(true);
    expect(isKnownCodexVersion("9.1.0")).toBe(false);

    const known = await adapter().capabilities();
    expect(known.hooks).toContain("PostToolUseFailure");
    expect(known.warnings).toBeUndefined();

    const old = await adapter({ version: "0.100.0" }).capabilities();
    expect(old.hooks).not.toContain("PostToolUseFailure");
    expect(old.warnings?.[0]).toContain(MIN_HOOKS_VERSION);

    const unknown = await adapter({ version: "9.1.0" }).capabilities();
    expect(unknown.hooks).toEqual(["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"]);
    expect(unknown.warnings?.[0]).toContain("9.1.0");
  });

  it("records the documented integration points as constants", () => {
    expect(CODEX_SKILLS_DIR).toBe(".agents/skills");
    expect(CODEX_HOOKS_FILE).toBe(".codex/hooks.json");
  });

  it("normalizes prompts, tools and session events", () => {
    expect(
      adapter().events.normalize({
        hook_event_name: "UserPromptSubmit",
        session_id: "s1",
        prompt: "hello",
      })?.payload,
    ).toEqual({ text: "hello" });

    expect(
      adapter().events.normalize({
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: "src/a.ts" },
        session_id: "s1",
      })?.payload,
    ).toEqual({ tool: "edit", files: ["src/a.ts"] });

    const failed = adapter().events.normalize({
      hook_event_name: "PostToolUseFailure",
      tool_name: "Bash",
      tool_input: { command: "bun test" },
      error: "exit 1",
      session_id: "s1",
    });
    expect(failed?.type).toBe("tool.failed");
    expect(failed?.payload).toEqual({ tool: "bash", command: "bun test", error: "exit 1" });

    expect(
      adapter().events.normalize({ hook_event_name: "SessionStart", source: "startup" })?.payload,
    ).toEqual({ source: "startup" });
    expect(
      adapter().events.normalize({ hook_event_name: "SessionEnd", reason: "done" })?.payload,
    ).toEqual({ reason: "done" });
    expect(adapter().events.normalize({ hook_event_name: "Stop", session_id: "s1" })?.type).toBe(
      "agent.response",
    );
  });

  it("ignores unknown hooks and malformed payloads", () => {
    expect(adapter().events.normalize({ hook_event_name: "SomethingNew" })).toBeNull();
    expect(adapter().events.normalize({ hook: "PreToolUse" })).toBeNull();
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

  it("has no credential access paths in its source (CLNT-CX-036)", () => {
    const source = readFileSync(
      new URL("../../src/connect/codex/adapter.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/auth\.json|credentials?\.json|OPENAI_API_KEY|env\.[A-Z_]*TOKEN/i);
    expect(source).not.toMatch(/readFile|homedir\(\)/);
  });
});

describe("Codex hook handler", () => {
  it("appends an event and enqueues an ingest job", () => {
    const { runtime, events, jobs } = createRuntime();
    const outcome = handleCodexHook(
      adapter(),
      {
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: "src/a.ts" },
        session_id: "s1",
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
    const outcome = handleCodexHook(
      adapter(),
      { hook_event_name: "PreCompact", session_id: "s1" },
      runtime,
    );
    expect(outcome).toEqual(
      expect.objectContaining({ handled: true, jobType: "session.checkpoint" }),
    );
    expect(events).toHaveLength(0);
    expect(jobs[0]?.payload).toEqual({ phase: "pre", sessionId: "s1" });
  });

  it("warns for unknown hooks and never throws", () => {
    const warnings: string[] = [];
    const { runtime } = createRuntime({ warn: (message) => warnings.push(message) });
    expect(handleCodexHook(adapter(), { hook_event_name: "SomethingNew" }, runtime)).toEqual(
      expect.objectContaining({ handled: false }),
    );
    expect(warnings).toHaveLength(1);

    const broken = createRuntime({
      appendEventWithJob() {
        throw new Error("disk full");
      },
    });
    expect(() =>
      handleCodexHook(adapter(), { hook_event_name: "Stop", session_id: "s1" }, broken.runtime),
    ).not.toThrow();
    expect(
      handleCodexHook(adapter(), { hook_event_name: "Stop", session_id: "s1" }, broken.runtime)
        .error,
    ).toBe("disk full");
  });
});

describe("Codex skill bridge", () => {
  function registryWithPending(): SkillRegistry {
    const registry = new SkillRegistry();
    registry.register(record(), approval());
    registry.register(
      record({ id: "sk_pending", lineageId: "lin_2", status: "pending_approval" }),
      approval({ subjectId: "sk_pending" }),
    );
    return registry;
  }

  it("lists and exports only active, approved skills with a manifest", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-codex-skills-"));
    const target = join(dir, ".agents", "skills");
    const skills = createCodexSkillAdapter({
      registry: registryWithPending(),
      scopeKey: SCOPE,
      isAuthorized: () => true,
      allowedDirs: [target],
      now: NOW,
    });
    const adapter = createCodexAdapter({
      scopeKey: SCOPE,
      version: "0.161.0",
      now: () => NOW,
      skills,
    });

    expect((await adapter.skills.listAvailable(SCOPE)).map((skill) => skill.id)).toEqual(["sk_1"]);

    const result = await adapter.skills.exportSkills(
      [{ id: "sk_1", lineageId: "lin_1", name: "cache-fix", version: 1, capabilities: [] }],
      { directory: target },
    );
    expect(result.written).toEqual(["sk_1"]);
    expect(existsSync(join(target, "sk_pending"))).toBe(false);
    expect(verifySkillExport(target)).toEqual(expect.objectContaining({ ok: true }));
  });

  it("never overwrites a foreign skill file and previews with dryRun", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-codex-skills-"));
    const target = join(dir, ".agents", "skills");
    mkdirSync(join(target, "sk_1"), { recursive: true });
    writeFileSync(join(target, "sk_1", SKILL_ENTRY_FILE), "user-owned\n");

    const skills = createCodexSkillAdapter({
      registry: registryWithPending(),
      scopeKey: SCOPE,
      isAuthorized: () => true,
      allowedDirs: [target],
      now: NOW,
    });
    const descriptor = {
      id: "sk_1",
      lineageId: "lin_1",
      name: "cache-fix",
      version: 1,
      capabilities: [],
    };
    const outcome = await skills.exportSkills([descriptor], { directory: target });
    expect(outcome.written).toEqual([]);
    expect(outcome.skipped).toContain("sk_1");
    expect(readFileSync(join(target, "sk_1", SKILL_ENTRY_FILE), "utf8")).toBe("user-owned\n");

    const preview = await skills.exportSkills([descriptor], { directory: target, dryRun: true });
    expect(preview.written).toEqual([]);
  });

  it("refuses to export outside the configured directories", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-codex-skills-"));
    const allowed = join(dir, "allowed");
    const skills = createCodexSkillAdapter({
      registry: registryWithPending(),
      scopeKey: SCOPE,
      isAuthorized: () => true,
      allowedDirs: [allowed],
      now: NOW,
    });
    await expect(
      skills.exportSkills(
        [{ id: "sk_1", lineageId: "lin_1", name: "cache-fix", version: 1, capabilities: [] }],
        { directory: join(dir, "outside") },
      ),
    ).rejects.toThrow(/not one of the configured directories/);
  });

  it("hides and refuses executable skills for a native-compat client", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-codex-skills-"));
    const target = join(dir, ".agents", "skills");
    const registry = new SkillRegistry();
    registry.register(record(), approval());
    registry.register(
      record({ id: "sk_exec", lineageId: "lin_exec", capabilities: ["run-scripts"] }),
      approval({ subjectId: "sk_exec" }),
    );
    const compat = createCodexSkillAdapter({
      registry,
      scopeKey: SCOPE,
      isAuthorized: () => true,
      allowedDirs: [target],
      now: NOW,
    });
    expect((await compat.listAvailable(SCOPE)).map((skill) => skill.id)).toEqual(["sk_1"]);
    const outcome = await compat.exportSkills(
      [
        {
          id: "sk_exec",
          lineageId: "lin_exec",
          name: "cache-fix",
          version: 1,
          capabilities: ["run-scripts"],
        },
      ],
      { directory: target },
    );
    expect(outcome.written).toEqual([]);
    expect(outcome.skipped).toEqual(["sk_exec"]);
    expect(existsSync(join(target, "sk_exec"))).toBe(false);

    const managed = createCodexSkillAdapter({
      registry,
      scopeKey: SCOPE,
      isAuthorized: () => true,
      allowedDirs: [target],
      delivery: "managed",
      now: NOW,
    });
    expect((await managed.listAvailable(SCOPE)).map((skill) => skill.id)).toEqual([
      "sk_1",
      "sk_exec",
    ]);
  });
});

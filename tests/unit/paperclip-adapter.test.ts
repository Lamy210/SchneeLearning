import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runConformance } from "../../src/connect/conformance/kit.js";
import {
  CONTROL_PLANE_TOOLS,
  createPaperclipAdapter,
  fetchArtifactToWorkdir,
  isForbiddenControlTool,
  mapTaskToSnapshotHints,
  type PaperclipMcpPort,
  paperclipTaskSchema,
  paperclipTaskUri,
  updateControlPlane,
} from "../../src/connect/paperclip/adapter.js";

const SCOPE = "org-a__repo-a";
const CLIENT = { id: "paperclip" as const, version: "0.1.0" };

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const TASK = {
  id: "task_1",
  title: "Fix the cache key",
  description: "Stale entries survive a key change",
  status: "blocked",
  openItems: ["Reproduce the stale entry", "Add a regression test"],
  decisions: ["Keep the cache facade"],
  comments: [{ author: "reviewer", at: "2026-12-19T00:00:00.000Z", body: "x".repeat(700) }],
  approval: { state: "pending" },
};

function createMockMcp(
  options: {
    resources?: Record<string, string>;
    tools?: string[];
    failRead?: string;
    failTool?: string;
  } = {},
) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const port: PaperclipMcpPort = {
    async readResource(uri) {
      if (options.failRead) throw new Error(options.failRead);
      const text = options.resources?.[uri];
      if (text === undefined) throw new Error(`404 not found: ${uri}`);
      return { uri, text };
    },
    async callTool(tool, args) {
      if (options.failTool) throw new Error(options.failTool);
      calls.push({ tool, args });
      return { ok: true };
    },
    async listTools() {
      return options.tools ?? Object.values(CONTROL_PLANE_TOOLS);
    },
  };
  return { port, calls };
}

describe("Paperclip adapter", () => {
  it("is fully disabled and keeps local features working when unconfigured (CLNT-PC-040)", async () => {
    const adapter = createPaperclipAdapter({
      scopeKey: SCOPE,
      version: "0.1.0",
      search: () => ({ text: "local knowledge", truncated: false, knowledgeIds: ["k1"] }),
    });
    const capabilities = await adapter.capabilities();
    expect(capabilities.mcp).toBe(false);
    expect(capabilities.warnings?.[0]).toContain("not configured");

    expect(await adapter.sessions.currentSession()).toBeNull();
    expect(await adapter.sessions.listImportable()).toEqual([]);
    expect(await adapter.sessions.snapshotHints()).toEqual({ client: CLIENT });

    // Local search keeps working without Paperclip.
    expect((await adapter.context.buildContext({ text: "q", scopeKey: SCOPE })).text).toBe(
      "local knowledge",
    );
    expect(await adapter.skills.listAvailable(SCOPE)).toEqual([]);
    expect(adapter.events.normalize({ anything: true })).toBeNull();
  });

  it("reports available features when the MCP server connects", async () => {
    const { port } = createMockMcp();
    const adapter = createPaperclipAdapter({ scopeKey: SCOPE, taskId: "task_1", mcp: port });
    const capabilities = await adapter.capabilities();
    expect(capabilities.mcp).toBe(true);
    expect(capabilities.warnings).toBeUndefined();
    expect(await adapter.sessions.currentSession()).toEqual({
      client: "paperclip",
      externalId: "task_1",
    });
    expect((await adapter.sessions.listImportable())[0]?.source).toBe("mcp");
  });

  it("maps the assignment into the snapshot core and truncates comments (CLNT-PC-041)", async () => {
    const { port } = createMockMcp({
      resources: { [paperclipTaskUri("task_1")]: JSON.stringify(TASK) },
    });
    const adapter = createPaperclipAdapter({ scopeKey: SCOPE, taskId: "task_1", mcp: port });
    const hints = await adapter.sessions.snapshotHints();

    expect(hints.client).toEqual(CLIENT);
    expect(hints.task).toEqual({
      title: "Fix the cache key",
      goal: "Stale entries survive a key change",
      status: "blocked",
    });
    expect(hints.openTasks?.map((item) => item.text)).toEqual([
      "Reproduce the stale entry",
      "Add a regression test",
    ]);
    expect(hints.decisions?.map((decision) => decision.text)).toEqual([
      "Keep the cache facade",
      "Paperclip approval state: pending",
    ]);
    const specific = hints.clientSpecific?.paperclip as {
      taskId: string;
      approvalState: string;
      commentCount: number;
      comments: { author: string; body: string }[];
    };
    expect(specific.taskId).toBe("task_1");
    expect(specific.approvalState).toBe("pending");
    expect(specific.commentCount).toBe(1);
    expect(specific.comments[0]?.author).toBe("reviewer");
    expect(specific.comments[0]?.body).toHaveLength(500);
  });

  it("records an out-of-scope read as an error without failing (CLNT-PC-041)", async () => {
    const { port } = createMockMcp({ failRead: "403 forbidden: task not visible" });
    const seen: string[] = [];
    const adapter = createPaperclipAdapter({
      scopeKey: SCOPE,
      taskId: "task_secret",
      mcp: port,
      onError: (message) => seen.push(message),
    });
    expect(await adapter.sessions.snapshotHints()).toEqual({ client: CLIENT });
    expect(adapter.errors()).toHaveLength(1);
    expect(adapter.errors()[0]).toContain("permission denied");
    expect(seen).toEqual(adapter.errors());
  });

  it("records malformed task documents as errors", async () => {
    const { port } = createMockMcp({ resources: { [paperclipTaskUri("task_1")]: "{not json" } });
    const adapter = createPaperclipAdapter({ scopeKey: SCOPE, taskId: "task_1", mcp: port });
    await adapter.sessions.snapshotHints();
    expect(adapter.errors()[0]).toContain("reading paperclip://tasks/task_1 failed");
  });

  it("passes the shared conformance kit", async () => {
    const { port } = createMockMcp();
    const adapter = createPaperclipAdapter({
      scopeKey: SCOPE,
      mcp: port,
      search: () => ({ text: "x".repeat(500), truncated: false, knowledgeIds: [] }),
      feedback: () => [
        {
          schemaVersion: 1,
          id: "dg_1",
          source: "client",
          severity: "warning",
          message: "m",
          fingerprint: "a".repeat(64),
          occurrence: {
            count: 1,
            firstSeenAt: "2026-12-19T00:00:00.000Z",
            lastSeenAt: "2026-12-19T00:00:00.000Z",
            sessions: [],
          },
          recurrence: "new",
          classification: "semantic-lint",
        },
      ],
    });
    expect((await runConformance(adapter)).ok).toBe(true);
  });
});

describe("Paperclip artifacts", () => {
  it("fetches over MCP and writes inside the working directory only (CLNT-PC-042)", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-paperclip-"));
    const { port } = createMockMcp({ resources: { "paperclip://artifacts/a.md": "# artifact" } });
    const result = await fetchArtifactToWorkdir({
      port,
      uri: "paperclip://artifacts/a.md",
      workdir: dir,
      relativePath: "docs/a.md",
    });
    expect(result.path).toBe(join(dir, "docs", "a.md"));
    expect(readFileSync(result.path, "utf8")).toBe("# artifact");

    await expect(
      fetchArtifactToWorkdir({
        port,
        uri: "paperclip://artifacts/a.md",
        workdir: dir,
        relativePath: "../escape.md",
      }),
    ).rejects.toThrow(/outside the working directory/);
    expect(existsSync(join(dir, "..", "escape.md"))).toBe(false);
  });

  it("rejects oversized artifacts and propagates read failures", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-paperclip-"));
    const { port } = createMockMcp({ resources: { "paperclip://artifacts/big": "x".repeat(64) } });
    await expect(
      fetchArtifactToWorkdir({
        port,
        uri: "paperclip://artifacts/big",
        workdir: dir,
        relativePath: "big.txt",
        maxBytes: 16,
      }),
    ).rejects.toThrow(/exceeds 16 bytes/);

    const broken = createMockMcp({ failRead: "connection reset" });
    await expect(
      fetchArtifactToWorkdir({
        port: broken.port,
        uri: "paperclip://artifacts/a",
        workdir: dir,
        relativePath: "a.txt",
      }),
    ).rejects.toThrow(/connection reset/);
  });
});

describe("Paperclip control plane", () => {
  it("performs only the allowlisted completion, blocker and comment writes (CLNT-PC-043)", async () => {
    const { port, calls } = createMockMcp();
    expect(
      await updateControlPlane(port, { kind: "complete", taskId: "task_1", summary: "done" }),
    ).toEqual({ ok: true, tool: CONTROL_PLANE_TOOLS.complete });
    expect(
      await updateControlPlane(port, { kind: "blocker", taskId: "task_1", reason: "waiting" }),
    ).toEqual({ ok: true, tool: CONTROL_PLANE_TOOLS.blocker });
    expect(
      await updateControlPlane(port, { kind: "comment", taskId: "task_1", body: "note" }),
    ).toEqual({ ok: true, tool: CONTROL_PLANE_TOOLS.comment });
    expect(calls.map((call) => call.tool)).toEqual(Object.values(CONTROL_PLANE_TOOLS));
    expect(calls[0]?.args).toEqual({ taskId: "task_1", summary: "done" });
  });

  it("cannot change Schnee approvals or revocations", async () => {
    // No action kind maps to an approval/revocation tool, and such tools are refused.
    for (const tool of Object.values(CONTROL_PLANE_TOOLS)) {
      expect(isForbiddenControlTool(tool)).toBe(false);
    }
    for (const tool of [
      "paperclip.approve_skill",
      "paperclip.revoke_knowledge",
      "paperclip.update_policy",
      "paperclip.grant_permission",
    ]) {
      expect(isForbiddenControlTool(tool)).toBe(true);
    }

    const { port, calls } = createMockMcp();
    const result = await updateControlPlane(port, { kind: "comment", taskId: "task_1", body: "x" });
    expect(result.ok).toBe(true);
    expect(calls.some((call) => isForbiddenControlTool(call.tool))).toBe(false);
  });

  it("reports disconnection and missing configuration without throwing", async () => {
    expect(
      await updateControlPlane(undefined, { kind: "comment", taskId: "t", body: "x" }),
    ).toEqual(expect.objectContaining({ ok: false, code: "not-configured" }));

    const { port } = createMockMcp({ failTool: "connection reset" });
    expect(await updateControlPlane(port, { kind: "complete", taskId: "t", summary: "s" })).toEqual(
      expect.objectContaining({ ok: false, code: "disconnected", reason: "connection reset" }),
    );
  });
});

describe("Paperclip security", () => {
  it("has no credential access paths in its source (CLNT-PC-044)", () => {
    const source = readFileSync(
      new URL("../../src/connect/paperclip/adapter.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /auth\.json|credentials?\.json|PAPERCLIP_[A-Z_]*TOKEN|env\.[A-Z_]*TOKEN/i,
    );
    expect(source).not.toMatch(/process\.env|homedir\(\)/);
  });

  it("validates task documents strictly", () => {
    expect(paperclipTaskSchema.safeParse({ title: "" }).success).toBe(false);
    expect(paperclipTaskSchema.safeParse(TASK).success).toBe(true);
    expect(
      mapTaskToSnapshotHints({ title: "t", status: "completed", openItems: [] }, CLIENT).task
        ?.status,
    ).toBe("done");
  });
});

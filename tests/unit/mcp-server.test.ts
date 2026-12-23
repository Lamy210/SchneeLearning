import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalBackend } from "../../src/mcp/local-backend.js";
import {
  createMcpServer,
  INVALID_PARAMS,
  INVALID_REQUEST,
  MCP_TOOLS,
  type McpBackend,
  METHOD_NOT_FOUND,
  runStdioServer,
} from "../../src/mcp/server.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

const NOW = "2026-12-18T00:00:00.000Z";

function fakeBackend(overrides: Partial<McpBackend> = {}) {
  const calls: unknown[] = [];
  const backend: McpBackend = {
    async search(input) {
      calls.push(input);
      return {
        hits: [{ documentId: "kn_1", title: "t", snippet: "s", score: 1 }],
        noAnswer: false,
      };
    },
    async getKnowledge(id) {
      calls.push(id);
      return id === "kn_1" ? { id, title: "t", text: "body", kind: "lesson" } : null;
    },
    ...overrides,
  };
  return { backend, calls };
}

function server(backend: McpBackend = fakeBackend().backend) {
  return createMcpServer({ backend, serverInfo: { name: "schneelearning", version: "test" } });
}

async function call(method: string, params?: unknown, id: number | string = 1) {
  const response = await server().handle({ jsonrpc: "2.0", id, method, params });
  return response as { result?: unknown; error?: { code: number; message: string } };
}

function toolCall(name: string, args: unknown) {
  return call("tools/call", { name, arguments: args });
}

describe("MCP server", () => {
  it("initializes with the protocol version, capabilities and server info", async () => {
    const response = await call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(response.result).toEqual(
      expect.objectContaining({
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "schneelearning", version: "test" },
      }),
    );
    expect(
      await server().handle({ jsonrpc: "2.0", method: "notifications/initialized" }),
    ).toBeNull();
  });

  it("lists only the search and knowledge tools", async () => {
    const response = (await call("tools/list")) as {
      result: { tools: { name: string; inputSchema: { additionalProperties?: boolean } }[] };
    };
    const names = response.result.tools.map((tool) => tool.name);
    expect(names).toEqual(["search", "get_knowledge"]);
    expect(names.some((name) => /approv|activat|revok|export|sync/i.test(name))).toBe(false);
    expect(MCP_TOOLS.every((tool) => tool.inputSchema.additionalProperties === false)).toBe(true);
  });

  it("calls search with defaults", async () => {
    const { backend, calls } = fakeBackend();
    const response = await createMcpServer({ backend }).handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "search", arguments: { query: "cache" } },
    });
    expect(calls).toEqual([{ query: "cache", limit: 10 }]);
    const result = (response as { result: { content: { text: string }[] } }).result;
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toEqual(
      expect.objectContaining({ noAnswer: false }),
    );
  });

  it("reads knowledge and hides missing or unauthorized records equally", async () => {
    const found = await toolCall("get_knowledge", { id: "kn_1" });
    expect(
      (found as { result: { content: { text: string }[] } }).result.content[0]?.text,
    ).toContain("body");

    const missing = await toolCall("get_knowledge", { id: "kn_9" });
    const missingResult = (missing as { result: { isError: boolean; content: { text: string }[] } })
      .result;
    expect(missingResult.isError).toBe(true);
    expect(missingResult.content[0]?.text).toBe("no knowledge found for this id in scope");
  });

  it("degrades a timed-out or failing backend instead of hanging", async () => {
    const hanging: McpBackend = {
      search: () => new Promise(() => {}),
      getKnowledge: () => new Promise(() => {}),
    };
    const timedOut = await createMcpServer({ backend: hanging, timeoutMs: 10 }).handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "search", arguments: { query: "x" } },
    });
    expect(JSON.stringify(timedOut)).toContain("timed out");
    expect(JSON.stringify(timedOut)).toContain("isError");
    expect(timedOut).not.toHaveProperty("error");

    const knowledgeTimeout = await createMcpServer({ backend: hanging, timeoutMs: 10 }).handle({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_knowledge", arguments: { id: "kn_1" } },
    });
    expect(JSON.stringify(knowledgeTimeout)).toContain("timed out");

    const failing: McpBackend = {
      search: async () => {
        throw new Error("index unavailable");
      },
      getKnowledge: async () => {
        throw new Error("index unavailable");
      },
    };
    const failed = await createMcpServer({ backend: failing }).handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_knowledge", arguments: { id: "kn_1" } },
    });
    expect(JSON.stringify(failed)).toContain("index unavailable");
    expect(JSON.stringify(failed)).toContain("isError");
    const throwingSearch: McpBackend = {
      ...failing,
      getKnowledge: async () => null,
    };
    const searchFailed = await createMcpServer({ backend: throwingSearch }).handle({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "search", arguments: { query: "x" } },
    });
    expect(JSON.stringify(searchFailed)).toContain("search failed");
  });

  it("rejects client-supplied scope and malformed arguments", async () => {
    const scoped = await toolCall("search", { query: "x", scopeKey: "org-b__repo-b" });
    expect(scoped.error?.code).toBe(INVALID_PARAMS);
    expect((await toolCall("search", { query: "" })).error?.code).toBe(INVALID_PARAMS);
    expect((await toolCall("unknown_tool", {})).error?.code).toBe(INVALID_PARAMS);
  });

  it("returns protocol errors for unknown methods and malformed requests", async () => {
    expect((await call("resources/list")).error?.code).toBe(METHOD_NOT_FOUND);
    const invalid = await server().handle({ id: 1, method: "nope" });
    expect((invalid as { error?: { code: number } }).error?.code).toBe(INVALID_REQUEST);
  });

  it("handles batches and drops notification responses", async () => {
    const response = await server().handle([
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
    ]);
    expect(Array.isArray(response)).toBe(true);
    expect(response).toHaveLength(1);
  });

  it("serves newline-delimited JSON over stdio", async () => {
    const input = [
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`,
      "not json\n",
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    ];
    async function* lines() {
      for (const line of input) yield line;
    }
    const output: string[] = [];
    await runStdioServer(server(), lines(), { write: (chunk) => output.push(chunk) });
    expect(output).toHaveLength(2);
    expect(JSON.parse(output[0] ?? "{}").result.protocolVersion).toBeDefined();
    expect(JSON.parse(output[1] ?? "{}").error.code).toBe(-32700);
  });
});

describe("local MCP backend", () => {
  let db: DatabaseSync | undefined;
  afterEach(() => {
    db?.close();
    db = undefined;
  });

  function setup() {
    db = openDatabase(":memory:");
    migrate(db);
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "kn_a",
      kind: "lesson",
      scopeKey: "org-a__repo-a",
      title: "cache key",
      text: "change the cache key carefully",
    });
    engine.upsertDocument({
      id: "kn_b",
      kind: "lesson",
      scopeKey: "org-b__repo-b",
      title: "other scope",
      text: "cache key in another org",
    });
    engine.upsertDocument({
      id: "kn_c",
      kind: "lesson",
      scopeKey: "org-a__repo-a",
      title: "revoked",
      text: "cache key revoked",
      status: "revoked",
    });
    engine.upsertDocument({
      id: "kn_d",
      kind: "lesson",
      scopeKey: "org-a__repo-a",
      title: "expired",
      text: "cache key expired",
      expiresAt: "2026-01-01T00:00:00.000Z",
    });
    return createLocalBackend({
      db,
      engine,
      scopeKey: "org-a__repo-a",
      now: () => NOW,
    });
  }

  it("searches only the bound scope and active records", async () => {
    const backend = setup();
    const result = await backend.search({ query: "cache key", limit: 10 });
    expect(result.hits.map((hit) => hit.documentId)).toContain("kn_a");
    expect(result.hits.map((hit) => hit.documentId)).not.toContain("kn_b");
    expect(result.hits.map((hit) => hit.documentId)).not.toContain("kn_c");
    expect(result.hits.map((hit) => hit.documentId)).not.toContain("kn_d");
  });

  it("reads knowledge only within scope and validity", async () => {
    const backend = setup();
    const found = await backend.getKnowledge("kn_a");
    expect(found).toEqual(expect.objectContaining({ id: "kn_a", kind: "lesson" }));
    // The indexed body comes back, so a broken rowid join cannot pass silently.
    expect(found?.text).toContain("cache");
    expect(found?.text).toContain("carefully");
    expect(await backend.getKnowledge("kn_b")).toBeNull();
    expect(await backend.getKnowledge("kn_c")).toBeNull();
    expect(await backend.getKnowledge("kn_d")).toBeNull();
    expect(await backend.getKnowledge("kn_missing")).toBeNull();

    // Metadata without index rows is still returned, with an empty body.
    db?.prepare(
      "INSERT INTO doc_meta (id, kind, scope_key, status, revoked, content_hash, title, language) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("kn_meta_only", "lesson", "org-a__repo-a", "active", 0, "hash", "meta only", "en");
    expect(await backend.getKnowledge("kn_meta_only")).toEqual(
      expect.objectContaining({ id: "kn_meta_only", text: "" }),
    );

    // A missing map row fails closed (empty body) instead of scanning or guessing.
    db?.prepare("DELETE FROM doc_bm25_map WHERE id = 'kn_a'").run();
    expect(await backend.getKnowledge("kn_a")).toEqual(
      expect.objectContaining({ id: "kn_a", text: "" }),
    );
  });

  it("records search usage metadata when enabled", async () => {
    db = openDatabase(":memory:");
    migrate(db);
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "kn_a",
      kind: "lesson",
      scopeKey: "org-a__repo-a",
      title: "cache key",
      text: "change the cache key carefully",
    });
    const backend = createLocalBackend({
      db,
      engine,
      scopeKey: "org-a__repo-a",
      recordUsage: true,
      sessionId: "ses_test",
      budgetTokens: 2000,
      now: () => NOW,
    });
    await backend.search({ query: "cache", limit: 5 });
    const row = db.prepare("SELECT type, session_id, payload FROM events").get() as {
      type: string;
      session_id: string;
      payload: string;
    };
    expect(row.type).toBe("retrieval.search");
    expect(row.session_id).toBe("ses_test");
    const payload = JSON.parse(row.payload) as Record<string, unknown>;
    expect(payload.hitIds).toEqual(["kn_a"]);
    expect(payload.tokensUsed).toBeGreaterThan(0);
    expect(payload.budgetTokens).toBe(2000);
    expect(payload.arms).toEqual([...(payload.arms as string[])].sort());
    // Only the hash of the query is stored, never the text.
    expect(Object.keys(payload)).not.toContain("query");
    expect(payload.queryHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("does not record usage by default", async () => {
    db = openDatabase(":memory:");
    migrate(db);
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "kn_a",
      kind: "lesson",
      scopeKey: "org-a__repo-a",
      title: "cache key",
      text: "cache key",
    });
    const backend = createLocalBackend({
      db,
      engine,
      scopeKey: "org-a__repo-a",
      now: () => NOW,
    });
    await backend.search({ query: "cache", limit: 5 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 0 });
  });

  it("keeps answering when the usage log fails", async () => {
    db = openDatabase(":memory:");
    migrate(db);
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "kn_a",
      kind: "lesson",
      scopeKey: "org-a__repo-a",
      title: "cache key",
      text: "cache key",
    });
    const broken = {
      prepare: () => {
        throw new Error("disk full");
      },
    } as unknown as DatabaseSync;
    const backend = createLocalBackend({
      db: broken,
      engine,
      scopeKey: "org-a__repo-a",
      recordUsage: true,
      now: () => NOW,
    });
    expect(
      (await backend.search({ query: "cache", limit: 5 })).hits.map((hit) => hit.documentId),
    ).toEqual(["kn_a"]);
  });
});

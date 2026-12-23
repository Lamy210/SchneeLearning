import { z } from "zod";

/** Protocol revision the server implements (MCP lifecycle). */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface McpSearchHit {
  documentId: string;
  title: string;
  snippet: string;
  score: number;
}

export interface McpKnowledge {
  id: string;
  title: string;
  text: string;
  kind: string;
}

/**
 * Scope and principal are bound when the backend is created, never taken
 * from tool arguments (CLNT-UC-008).
 */
export interface McpBackend {
  search(input: {
    query: string;
    limit: number;
  }): Promise<{ hits: McpSearchHit[]; noAnswer: boolean }>;
  getKnowledge(id: string): Promise<McpKnowledge | null>;
}

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
} & ({ result: unknown; error?: undefined } | { result?: undefined; error: JsonRpcError });

const requestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.unknown().optional(),
});

const searchArgsSchema = z
  .object({
    query: z.string().min(1).max(2000),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

const getArgsSchema = z.object({ id: z.string().min(1).max(200) }).strict();

const toolCallSchema = z.object({
  name: z.string().min(1),
  arguments: z.unknown().optional(),
});

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Search and knowledge reference only. Approval, activation, revocation,
 * export and sync are deliberately not exposed over MCP.
 */
export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "search",
    description:
      "Search active knowledge visible to this session's scope. Returns ranked hits with snippets.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 2000 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "get_knowledge",
    description: "Read one knowledge record by id if it is active and visible to this scope.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", minLength: 1, maxLength: 200 } },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

export interface McpServerOptions {
  backend: McpBackend;
  serverInfo?: { name: string; version: string };
  instructions?: string;
  /**
   * Per-tool-call limit; a timed-out call returns a degraded tool result. It
   * bounds the await, not the work: a synchronous backend cannot be preempted.
   */
  timeoutMs?: number;
}

/** Default per-tool-call limit. */
export const DEFAULT_TOOL_TIMEOUT_MS = 5000;

const TIMEOUT = Symbol("timeout");

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface McpToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

function degraded(message: string): McpToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

export interface McpServer {
  /** Handles one JSON-RPC message (or a batch); null means no response. */
  handle(message: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
}

function success(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function failure(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Creates the MCP server. Tools enforce scope and validity through the backend. */
export function createMcpServer(options: McpServerOptions): McpServer {
  const info = options.serverInfo ?? { name: "schneelearning", version: "0.0.0" };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  // setTimeout silently clamps out-of-range values to 1ms.
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error(`timeoutMs must be an integer between 1 and 2147483647, got ${timeoutMs}`);
  }

  async function toolCall(params: unknown): Promise<JsonRpcResponse["result"] | JsonRpcError> {
    const call = toolCallSchema.safeParse(params);
    if (!call.success) {
      return { code: INVALID_PARAMS, message: "invalid tool call" };
    }
    const args = call.data.arguments ?? {};
    if (call.data.name === "search") {
      const parsed = searchArgsSchema.safeParse(args);
      if (!parsed.success) return { code: INVALID_PARAMS, message: "invalid search arguments" };
      try {
        const result = await withTimeout(
          options.backend.search({ query: parsed.data.query, limit: parsed.data.limit ?? 10 }),
          timeoutMs,
        );
        if (result === TIMEOUT) return degraded("search timed out; no results returned");
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
        };
      } catch (error) {
        return degraded(
          `search failed: ${error instanceof Error ? error.message : "internal error"}`,
        );
      }
    }
    if (call.data.name === "get_knowledge") {
      const parsed = getArgsSchema.safeParse(args);
      if (!parsed.success)
        return { code: INVALID_PARAMS, message: "invalid get_knowledge arguments" };
      try {
        const knowledge = await withTimeout(
          options.backend.getKnowledge(parsed.data.id),
          timeoutMs,
        );
        if (knowledge === TIMEOUT) return degraded("knowledge lookup timed out");
        // The same answer for missing and unauthorized records avoids an existence oracle.
        return knowledge
          ? { content: [{ type: "text", text: JSON.stringify(knowledge) }] }
          : {
              content: [{ type: "text", text: "no knowledge found for this id in scope" }],
              isError: true,
            };
      } catch (error) {
        return degraded(
          `knowledge lookup failed: ${error instanceof Error ? error.message : "internal error"}`,
        );
      }
    }
    return { code: INVALID_PARAMS, message: `unknown tool: ${call.data.name}` };
  }

  async function dispatch(request: z.infer<typeof requestSchema>): Promise<JsonRpcResponse | null> {
    const id = request.id ?? null;
    const isNotification = request.id === undefined;
    const respond = (response: JsonRpcResponse): JsonRpcResponse | null =>
      isNotification ? null : response;

    switch (request.method) {
      case "initialize":
        return respond(
          success(id, {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: info,
            ...(options.instructions ? { instructions: options.instructions } : {}),
          }),
        );
      case "notifications/initialized":
      case "notifications/cancelled":
        return null;
      case "ping":
        return respond(success(id, {}));
      case "tools/list":
        return respond(success(id, { tools: MCP_TOOLS }));
      case "tools/call": {
        if (isNotification) return null;
        try {
          const result = await toolCall(request.params);
          return "code" in (result as JsonRpcError)
            ? failure(id, (result as JsonRpcError).code, (result as JsonRpcError).message)
            : success(id, result);
        } catch (error) {
          return failure(
            id,
            INTERNAL_ERROR,
            error instanceof Error ? error.message : "internal error",
          );
        }
      }
      default:
        return respond(failure(id, METHOD_NOT_FOUND, `method not found: ${request.method}`));
    }
  }

  async function handleOne(message: unknown): Promise<JsonRpcResponse | null> {
    const parsed = requestSchema.safeParse(message);
    if (!parsed.success) {
      return failure(null, INVALID_REQUEST, "invalid JSON-RPC request");
    }
    return dispatch(parsed.data);
  }

  return {
    async handle(message) {
      if (Array.isArray(message)) {
        if (message.length === 0) return failure(null, INVALID_REQUEST, "empty batch");
        const responses: JsonRpcResponse[] = [];
        for (const item of message) {
          const response = await handleOne(item);
          if (response) responses.push(response);
        }
        return responses.length > 0 ? responses : null;
      }
      return handleOne(message);
    },
  };
}

export interface LineWriter {
  write(chunk: string): void;
}

/**
 * Newline-delimited JSON over stdio (MCP stdio transport). Invalid lines get
 * a parse error but do not stop the server.
 */
export async function runStdioServer(
  server: McpServer,
  input: AsyncIterable<string | Uint8Array>,
  output: LineWriter,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";

  async function handleLine(line: string): Promise<void> {
    if (line.trim() === "") return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "parse error" } })}\n`,
      );
      return;
    }
    const response = await server.handle(message);
    if (!response) return;
    for (const item of Array.isArray(response) ? response : [response]) {
      output.write(`${JSON.stringify(item)}\n`);
    }
  }

  for await (const chunk of input) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      await handleLine(line);
      index = buffer.indexOf("\n");
    }
  }
  if (buffer.trim() !== "") await handleLine(buffer);
}

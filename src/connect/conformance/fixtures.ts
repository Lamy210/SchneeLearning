import type { ClientId } from "../contract/types.js";

/**
 * Golden client payloads (CLNT-UC-007). They are synthetic but shaped like
 * the documented hooks; the point is that equivalent client events normalize
 * to one common event regardless of the client.
 */
export interface GoldenFixture {
  name: string;
  client: ClientId;
  /** Fixtures sharing a key must normalize to the same common event. */
  equivalenceKey?: string;
  raw: unknown;
  /** null means the adapter must ignore the payload. */
  normalized: {
    type: string;
    sessionId?: string;
    payload: Record<string, unknown>;
  } | null;
}

export const GOLDEN_FIXTURES: readonly GoldenFixture[] = [
  {
    name: "claude-code PostToolUse",
    client: "claude-code",
    equivalenceKey: "tool-completed-edit",
    raw: {
      hook: "PostToolUse",
      tool_name: "Edit",
      tool_input: { file_path: "src/a.ts" },
      session_id: "s1",
    },
    normalized: {
      type: "tool.completed",
      sessionId: "s1",
      payload: { tool: "edit", files: ["src/a.ts"] },
    },
  },
  {
    name: "opencode tool.execute.after",
    client: "opencode",
    equivalenceKey: "tool-completed-edit",
    raw: {
      event: "tool.execute.after",
      tool: "edit",
      args: { filePath: "src/a.ts" },
      sessionID: "s1",
    },
    normalized: {
      type: "tool.completed",
      sessionId: "s1",
      payload: { tool: "edit", files: ["src/a.ts"] },
    },
  },
  {
    name: "claude-code PostToolUseFailure",
    client: "claude-code",
    equivalenceKey: "tool-failed-test",
    raw: {
      hook: "PostToolUseFailure",
      tool_name: "Bash",
      tool_input: { command: "bun test" },
      error: "exit 1",
      session_id: "s1",
    },
    normalized: {
      type: "tool.failed",
      sessionId: "s1",
      payload: { tool: "bash", command: "bun test", error: "exit 1" },
    },
  },
  {
    name: "opencode failed tool",
    client: "opencode",
    equivalenceKey: "tool-failed-test",
    raw: {
      event: "tool.execute.after",
      tool: "bash",
      args: { command: "bun test" },
      error: "exit 1",
      sessionID: "s1",
    },
    normalized: {
      type: "tool.failed",
      sessionId: "s1",
      payload: { tool: "bash", command: "bun test", error: "exit 1" },
    },
  },
  {
    name: "claude-code unknown hook",
    client: "claude-code",
    raw: { hook: "SomethingNew", session_id: "s1" },
    normalized: null,
  },
  {
    name: "opencode unknown event",
    client: "opencode",
    raw: { event: "brand.new", sessionID: "s1" },
    normalized: null,
  },
  {
    name: "codex PostToolUse",
    client: "codex",
    equivalenceKey: "tool-completed-edit",
    raw: {
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
      tool_input: { file_path: "src/a.ts" },
      session_id: "s1",
    },
    normalized: {
      type: "tool.completed",
      sessionId: "s1",
      payload: { tool: "edit", files: ["src/a.ts"] },
    },
  },
  {
    name: "codex PostToolUseFailure",
    client: "codex",
    equivalenceKey: "tool-failed-test",
    raw: {
      hook_event_name: "PostToolUseFailure",
      tool_name: "Bash",
      tool_input: { command: "bun test" },
      error: "exit 1",
      session_id: "s1",
    },
    normalized: {
      type: "tool.failed",
      sessionId: "s1",
      payload: { tool: "bash", command: "bun test", error: "exit 1" },
    },
  },
  {
    name: "codex unknown hook",
    client: "codex",
    raw: { hook_event_name: "SomethingNew", session_id: "s1" },
    normalized: null,
  },
];

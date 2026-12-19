import { join } from "node:path";
import {
  applyJsonMcpRegistration,
  type JsonMcpApplyResult,
  type JsonMcpRegistration,
  type JsonMcpRegistrationOptions,
  previewJsonMcpRegistration,
  SCHNEE_MCP_SERVER_NAME,
} from "../shared/mcp-json.js";

/** Project MCP configuration read by Claude Code (docs/specifications/client-adapters.md §4.1). */
export const CLAUDE_MCP_CONFIG_FILE = ".mcp.json";
export const SCHNEE_MCP_SERVER = SCHNEE_MCP_SERVER_NAME;

export interface ClaudeCodeMcpRegistrationOptions {
  /** Executable Claude Code starts; the installed CLI by default. */
  command?: string;
  args?: readonly string[];
}

export type ClaudeCodeMcpRegistration = JsonMcpRegistration;
export type ClaudeCodeMcpApplyResult = JsonMcpApplyResult;

function registrationOptions(
  cwd: string,
  options: ClaudeCodeMcpRegistrationOptions,
): JsonMcpRegistrationOptions {
  return {
    path: join(cwd, CLAUDE_MCP_CONFIG_FILE),
    serversKey: "mcpServers",
    serverName: SCHNEE_MCP_SERVER,
    entry: {
      command: options.command ?? "schnee",
      args: [...(options.args ?? ["mcp"])],
    },
  };
}

/**
 * Previews the MCP registration for `.mcp.json` without touching the file.
 * Existing servers are preserved and an existing `schnee` entry is never
 * overwritten; other settings in the file are left untouched.
 */
export function previewClaudeCodeMcpRegistration(
  cwd: string,
  options: ClaudeCodeMcpRegistrationOptions = {},
): ClaudeCodeMcpRegistration {
  return previewJsonMcpRegistration(registrationOptions(cwd, options));
}

/** Writes only with explicit consent; see the shared JSON merge rules. */
export function applyClaudeCodeMcpRegistration(
  cwd: string,
  options: ClaudeCodeMcpRegistrationOptions & { consent: boolean },
): ClaudeCodeMcpApplyResult {
  return applyJsonMcpRegistration({
    ...registrationOptions(cwd, options),
    consent: options.consent,
  });
}

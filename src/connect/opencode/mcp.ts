import { join } from "node:path";
import {
  applyJsonMcpRegistration,
  type JsonMcpApplyResult,
  type JsonMcpRegistration,
  type JsonMcpRegistrationOptions,
  previewJsonMcpRegistration,
  SCHNEE_MCP_SERVER_NAME,
} from "../shared/mcp-json.js";

/** Project configuration read by OpenCode (docs/specifications/client-adapters.md §5.1). */
export const OPENCODE_CONFIG_FILE = "opencode.json";
export const OPENCODE_JSONC_FILE = "opencode.jsonc";
export const SCHNEE_MCP_SERVER = SCHNEE_MCP_SERVER_NAME;

export interface OpencodeMcpRegistrationOptions {
  /** Executable OpenCode starts; the installed CLI by default. */
  command?: string;
  args?: readonly string[];
}

export type OpencodeMcpRegistration = JsonMcpRegistration;
export type OpencodeMcpApplyResult = JsonMcpApplyResult;

function registrationOptions(
  cwd: string,
  options: OpencodeMcpRegistrationOptions,
): JsonMcpRegistrationOptions {
  return {
    path: join(cwd, OPENCODE_CONFIG_FILE),
    serversKey: "mcp",
    serverName: SCHNEE_MCP_SERVER,
    entry: {
      type: "local",
      command: [options.command ?? "schnee", ...(options.args ?? ["mcp"])],
      enabled: true,
    },
    initial: { $schema: "https://opencode.ai/config.json" },
    jsoncPath: join(cwd, OPENCODE_JSONC_FILE),
  };
}

/**
 * Previews the MCP registration for opencode.json without touching the file.
 * Existing keys are preserved, an existing `schnee` entry is never overwritten
 * and `opencode.jsonc` is refused (comments cannot be preserved safely).
 */
export function previewOpencodeMcpRegistration(
  cwd: string,
  options: OpencodeMcpRegistrationOptions = {},
): OpencodeMcpRegistration {
  return previewJsonMcpRegistration(registrationOptions(cwd, options));
}

/** Writes only with explicit consent; see the shared JSON merge rules. */
export function applyOpencodeMcpRegistration(
  cwd: string,
  options: OpencodeMcpRegistrationOptions & { consent: boolean },
): OpencodeMcpApplyResult {
  return applyJsonMcpRegistration({
    ...registrationOptions(cwd, options),
    consent: options.consent,
  });
}

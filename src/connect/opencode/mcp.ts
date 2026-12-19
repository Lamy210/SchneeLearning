import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** Project configuration read by OpenCode (docs/specifications/client-adapters.md §5.1). */
export const OPENCODE_CONFIG_FILE = "opencode.json";
export const OPENCODE_JSONC_FILE = "opencode.jsonc";
export const SCHNEE_MCP_SERVER = "schnee";

export interface OpencodeMcpRegistrationOptions {
  /** Executable OpenCode starts; the installed CLI by default. */
  command?: string;
  args?: readonly string[];
}

export interface OpencodeMcpRegistration {
  path: string;
  action: "create" | "update" | "already-registered";
  /** Other MCP servers already configured; never touched. */
  existingServers: string[];
  /** Full JSON text that would be (or was) written; undefined when no change. */
  content?: string;
}

interface OpencodeConfig {
  $schema?: string;
  mcp?: Record<string, unknown>;
  [key: string]: unknown;
}

function entry(command: string, args: readonly string[]): Record<string, unknown> {
  return { type: "local", command: [command, ...args], enabled: true };
}

/**
 * Previews the MCP registration for opencode.json without touching the file
 * (CLNT-OC MCP). Existing keys are preserved; an existing `schnee` entry is
 * never overwritten. `opencode.jsonc` is not modified automatically because
 * comments cannot be preserved safely - the caller must edit it by hand.
 */
export function previewOpencodeMcpRegistration(
  cwd: string,
  options: OpencodeMcpRegistrationOptions = {},
): OpencodeMcpRegistration {
  const path = join(cwd, OPENCODE_CONFIG_FILE);
  const command = options.command ?? "schnee";
  const args = options.args ?? ["mcp"];
  if (existsSync(join(cwd, OPENCODE_JSONC_FILE)) && !existsSync(path)) {
    throw new Error(
      `${OPENCODE_JSONC_FILE} is not modified automatically (comments cannot be preserved); add { "mcp": { "${SCHNEE_MCP_SERVER}": { "type": "local", "command": ["${command}", ...] } } } by hand or create ${OPENCODE_CONFIG_FILE}`,
    );
  }

  if (!existsSync(path)) {
    const config: OpencodeConfig = {
      $schema: "https://opencode.ai/config.json",
      mcp: { [SCHNEE_MCP_SERVER]: entry(command, args) },
    };
    return {
      path,
      action: "create",
      existingServers: [],
      content: `${JSON.stringify(config, null, 2)}\n`,
    };
  }

  const raw = readFileSync(path, "utf8");
  let config: OpencodeConfig;
  try {
    config = JSON.parse(raw) as OpencodeConfig;
  } catch (error) {
    throw new Error(
      `refusing to modify ${OPENCODE_CONFIG_FILE}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`refusing to modify ${OPENCODE_CONFIG_FILE}: expected a JSON object`);
  }
  const servers = Object.keys(config.mcp ?? {}).sort();
  if (servers.includes(SCHNEE_MCP_SERVER)) {
    return { path, action: "already-registered", existingServers: servers };
  }
  const next: OpencodeConfig = {
    ...config,
    mcp: { ...(config.mcp ?? {}), [SCHNEE_MCP_SERVER]: entry(command, args) },
  };
  return {
    path,
    action: "update",
    existingServers: servers,
    content: `${JSON.stringify(next, null, 2)}\n`,
  };
}

export interface OpencodeMcpApplyResult {
  written: boolean;
  reason?: "no-consent" | "already-registered" | "symlink";
  registration: OpencodeMcpRegistration;
}

/**
 * Re-previews and writes with explicit consent; client configuration is never
 * changed silently. The write is atomic and preserves the existing file mode.
 */
export function applyOpencodeMcpRegistration(
  cwd: string,
  options: OpencodeMcpRegistrationOptions & { consent: boolean },
): OpencodeMcpApplyResult {
  if (!options.consent) {
    return {
      written: false,
      reason: "no-consent",
      registration: {
        path: join(cwd, OPENCODE_CONFIG_FILE),
        action: "already-registered",
        existingServers: [],
      },
    };
  }
  const registration = previewOpencodeMcpRegistration(cwd, options);
  if (registration.action === "already-registered" || registration.content === undefined) {
    return { written: false, reason: "already-registered", registration };
  }
  const directory = dirname(registration.path);
  if (existsSync(registration.path) && lstatSync(registration.path).isSymbolicLink()) {
    return { written: false, reason: "symlink", registration };
  }
  if (existsSync(directory)) {
    const expected = join(realpathSync(cwd), relative(resolve(cwd), directory));
    if (realpathSync(directory) !== expected) {
      return { written: false, reason: "symlink", registration };
    }
  }
  const mode = existsSync(registration.path) ? statSync(registration.path).mode & 0o777 : 0o600;
  mkdirSync(directory, { recursive: true });
  const temporary = `${registration.path}.${process.pid}.tmp`;
  writeFileSync(temporary, registration.content, { encoding: "utf8", mode });
  chmodSync(temporary, mode);
  renameSync(temporary, registration.path);
  return { written: true, registration };
}

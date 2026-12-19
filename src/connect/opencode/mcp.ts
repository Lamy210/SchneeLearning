import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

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
  /** The `mcp.schnee` entry that would be added; safe to print (no secrets). */
  entry: Record<string, unknown>;
  /** Full JSON text that would be (or was) written; undefined when no change. */
  content?: string;
  /** Original file text the preview was based on; guards against a concurrent edit. */
  baseContent?: string;
}

interface OpencodeConfig {
  $schema?: string;
  mcp?: unknown;
  [key: string]: unknown;
}

function entry(command: string, args: readonly string[]): Record<string, unknown> {
  return { type: "local", command: [command, ...args], enabled: true };
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function parseConfig(raw: string, path: string): OpencodeConfig {
  // A UTF-8 BOM is not part of JSON; it is dropped (and not written back).
  const text = raw.replace(/^\uFEFF/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `refusing to modify ${path}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`refusing to modify ${path}: expected a JSON object`);
  }
  const config = parsed as OpencodeConfig;
  if (
    config.mcp !== undefined &&
    (config.mcp === null || typeof config.mcp !== "object" || Array.isArray(config.mcp))
  ) {
    throw new Error(`refusing to modify ${path}: "mcp" is not an object`);
  }
  return config;
}

/**
 * Previews the MCP registration for opencode.json without touching the file.
 * Existing keys are preserved; an existing `schnee` entry is never
 * overwritten. `opencode.jsonc` is not modified automatically because comments
 * cannot be preserved safely - the caller must edit it by hand. The file is
 * normalized as JSON on write (duplicate keys and exotic number literals are
 * not preserved), so a file that matters byte for byte should be edited by hand.
 */
export function previewOpencodeMcpRegistration(
  cwd: string,
  options: OpencodeMcpRegistrationOptions = {},
): OpencodeMcpRegistration {
  const path = join(cwd, OPENCODE_CONFIG_FILE);
  const command = options.command ?? "schnee";
  const args = options.args ?? ["mcp"];
  const schneeEntry = entry(command, args);
  if (existsSync(join(cwd, OPENCODE_JSONC_FILE)) && !existsSync(path)) {
    throw new Error(
      `${OPENCODE_JSONC_FILE} is not modified automatically (comments cannot be preserved); add { "mcp": { "${SCHNEE_MCP_SERVER}": ${JSON.stringify(schneeEntry)} } } by hand or create ${OPENCODE_CONFIG_FILE}`,
    );
  }

  if (!existsSync(path)) {
    const config: OpencodeConfig = {
      $schema: "https://opencode.ai/config.json",
      mcp: { [SCHNEE_MCP_SERVER]: schneeEntry },
    };
    return {
      path,
      action: "create",
      existingServers: [],
      entry: schneeEntry,
      content: `${JSON.stringify(config, null, 2)}\n`,
    };
  }

  const baseContent = readFileSync(path, "utf8");
  const config = parseConfig(baseContent, path);
  const mcp = (config.mcp ?? {}) as Record<string, unknown>;
  const servers = Object.keys(mcp).sort();
  if (servers.includes(SCHNEE_MCP_SERVER)) {
    return { path, action: "already-registered", existingServers: servers, entry: schneeEntry };
  }
  const next: OpencodeConfig = {
    ...config,
    mcp: { ...mcp, [SCHNEE_MCP_SERVER]: schneeEntry },
  };
  return {
    path,
    action: "update",
    existingServers: servers,
    entry: schneeEntry,
    content: `${JSON.stringify(next, null, 2)}\n`,
    baseContent,
  };
}

export interface OpencodeMcpApplyResult {
  written: boolean;
  reason?: "no-consent" | "already-registered" | "symlink" | "changed";
  registration: OpencodeMcpRegistration;
}

/**
 * Re-previews and writes with explicit consent; client configuration is never
 * changed silently. The write is atomic, preserves the existing file mode,
 * refuses symlinks and never overwrites a file that changed after the preview.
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
        entry: {},
      },
    };
  }
  const registration = previewOpencodeMcpRegistration(cwd, options);
  if (registration.action === "already-registered" || registration.content === undefined) {
    return { written: false, reason: "already-registered", registration };
  }
  if (isSymlink(registration.path)) {
    return { written: false, reason: "symlink", registration };
  }
  // The file was created or edited between the preview and now: start over.
  const current = existsSync(registration.path)
    ? readFileSync(registration.path, "utf8")
    : undefined;
  if (current !== registration.baseContent) {
    return { written: false, reason: "changed", registration };
  }

  const mode = current !== undefined ? statSync(registration.path).mode & 0o777 : 0o600;
  mkdirSync(dirname(registration.path), { recursive: true });
  const temporary = `${registration.path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    // "wx" never follows a pre-planted symlink or overwrites an existing temp file.
    writeFileSync(temporary, registration.content, { encoding: "utf8", mode, flag: "wx" });
    chmodSync(temporary, mode);
    renameSync(temporary, registration.path);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // already renamed or never created
    }
    throw error;
  }
  return { written: true, registration };
}

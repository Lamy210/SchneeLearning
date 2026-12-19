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
import { basename, dirname } from "node:path";

/**
 * Shared, conservative JSON merge for client MCP configuration. Every client
 * (OpenCode, Claude Code, ...) keeps its own file and server-entry shape; the
 * safety rules are identical: never overwrite an existing entry or unrelated
 * keys, refuse shapes that cannot be merged, preview without writing, write
 * atomically only with consent.
 */
/** The one server name every client registers. */
export const SCHNEE_MCP_SERVER_NAME = "schnee";

export interface JsonMcpRegistrationOptions {
  /** Absolute path of the JSON config file. */
  path: string;
  /** Top-level key that holds the servers: "mcp" or "mcpServers". */
  serversKey: string;
  serverName: string;
  /** The server entry this integration writes. */
  entry: Record<string, unknown>;
  /** Extra content for a newly created file (e.g. a $schema hint). */
  initial?: Record<string, unknown>;
  /** Refuse automatically when this sibling exists and the config does not. */
  jsoncPath?: string;
}

export interface JsonMcpRegistration {
  path: string;
  action: "create" | "update" | "already-registered";
  /** Other servers already configured; never touched. */
  existingServers: string[];
  /** The entry that would be added; safe to print (no existing secrets). */
  entry: Record<string, unknown>;
  /** Full JSON text that would be (or was) written; undefined when no change. */
  content?: string;
  /** Original file text the preview was based on; guards against a concurrent edit. */
  baseContent?: string;
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function parseObject(raw: string, path: string): Record<string, unknown> {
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
  return parsed as Record<string, unknown>;
}

/**
 * Previews merging one MCP server entry. The file is normalized as JSON on
 * write (duplicate keys and exotic number literals are not preserved), so a
 * file that matters byte for byte should be edited by hand.
 */
export function previewJsonMcpRegistration(
  options: JsonMcpRegistrationOptions,
): JsonMcpRegistration {
  const { path, serversKey, serverName, entry } = options;
  if (options.jsoncPath && existsSync(options.jsoncPath) && !existsSync(path)) {
    throw new Error(
      `${basename(options.jsoncPath)} is not modified automatically (comments cannot be preserved); add { "${serversKey}": { "${serverName}": ${JSON.stringify(entry)} } } by hand or create ${basename(path)}`,
    );
  }

  if (!existsSync(path)) {
    const config: Record<string, unknown> = {
      ...(options.initial ?? {}),
      [serversKey]: { [serverName]: entry },
    };
    return {
      path,
      action: "create",
      existingServers: [],
      entry,
      content: `${JSON.stringify(config, null, 2)}\n`,
    };
  }

  const baseContent = readFileSync(path, "utf8");
  const config = parseObject(baseContent, path);
  const existing = config[serversKey];
  if (
    existing !== undefined &&
    (existing === null || typeof existing !== "object" || Array.isArray(existing))
  ) {
    throw new Error(`refusing to modify ${path}: "${serversKey}" is not an object`);
  }
  const servers = (existing ?? {}) as Record<string, unknown>;
  const names = Object.keys(servers).sort();
  if (names.includes(serverName)) {
    return { path, action: "already-registered", existingServers: names, entry };
  }
  const next = { ...config, [serversKey]: { ...servers, [serverName]: entry } };
  return {
    path,
    action: "update",
    existingServers: names,
    entry,
    content: `${JSON.stringify(next, null, 2)}\n`,
    baseContent,
  };
}

export interface JsonMcpApplyResult {
  written: boolean;
  reason?: "no-consent" | "already-registered" | "symlink" | "changed";
  registration: JsonMcpRegistration;
}

/**
 * Re-previews and writes with explicit consent. The write is atomic, preserves
 * the existing file mode, refuses symlinks and never overwrites a file that
 * changed after the preview.
 */
export function applyJsonMcpRegistration(
  options: JsonMcpRegistrationOptions & { consent: boolean },
): JsonMcpApplyResult {
  if (!options.consent) {
    return {
      written: false,
      reason: "no-consent",
      registration: {
        path: options.path,
        action: "already-registered",
        existingServers: [],
        entry: {},
      },
    };
  }
  const registration = previewJsonMcpRegistration(options);
  if (registration.action === "already-registered" || registration.content === undefined) {
    return { written: false, reason: "already-registered", registration };
  }
  if (isSymlink(registration.path)) {
    return { written: false, reason: "symlink", registration };
  }
  const current = existsSync(registration.path)
    ? readFileSync(registration.path, "utf8")
    : undefined;
  if (current !== registration.baseContent) {
    return { written: false, reason: "changed", registration };
  }

  const mode = current !== undefined ? statSync(registration.path).mode & 0o777 : 0o600;
  mkdirSync(dirname(registration.path), { recursive: true });
  const temporary = `${registration.path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  let created = false;
  try {
    // "wx" never follows a pre-planted symlink or overwrites an existing temp file.
    writeFileSync(temporary, registration.content, { encoding: "utf8", mode, flag: "wx" });
    created = true;
    chmodSync(temporary, mode);
    renameSync(temporary, registration.path);
    created = false; // renamed: nothing left to clean up
  } catch (error) {
    if (created) {
      try {
        unlinkSync(temporary);
      } catch {
        // the rename may have won a race; keep the original error
      }
    }
    throw error;
  }
  return { written: true, registration };
}

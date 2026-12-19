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
import { SCHNEE_MCP_SERVER_NAME } from "../shared/mcp-json.js";

/** Project MCP configuration read by Codex (docs/specifications/client-adapters.md §6.1). */
export const CODEX_CONFIG_FILE = ".codex/config.toml";
export const SCHNEE_MCP_SERVER = SCHNEE_MCP_SERVER_NAME;

export interface CodexMcpRegistrationOptions {
  /** Executable Codex starts; the installed CLI by default. */
  command?: string;
  args?: readonly string[];
}

export interface CodexMcpRegistration {
  path: string;
  action: "create" | "append" | "already-registered";
  /** Other `[mcp_servers.*]` entries already present; never touched. */
  existingServers: string[];
  /** What would be (or was) written; undefined when nothing changes. */
  content?: string;
}

/** Removes a trailing comment while respecting quoted strings. */
function stripComment(line: string): string {
  let quote: string | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      if (char === "\\" && quote === '"') index += 1;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "#") {
      return line.slice(0, index);
    }
  }
  return line;
}

/** Splits a (possibly quoted) dotted key path: `mcp_servers."a.b"` → [mcp_servers, a.b]. */
function splitKeyPath(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | undefined;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index] as string;
    if (quote) {
      if (char === "\\" && quote === '"') {
        current += raw[index + 1] ?? "";
        index += 1;
      } else if (char === quote) {
        quote = undefined;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ".") {
      tokens.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  tokens.push(current.trim());
  return tokens.filter((token) => token.length > 0);
}

function indexOutsideQuotes(line: string, needle: string): number {
  let quote: string | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      if (char === "\\" && quote === '"') index += 1;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === needle) {
      return index;
    }
  }
  return -1;
}

/** Net bracket depth of a line, ignoring quoted strings. */
function bracketDelta(line: string): number {
  let depth = 0;
  let quote: string | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      if (char === "\\" && quote === '"') index += 1;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[" || char === "{") {
      depth += 1;
    } else if (char === "]" || char === "}") {
      depth -= 1;
    }
  }
  return depth;
}

/** Top-level keys of an inline table value: `{ schnee = {...}, other = 1 }`. */
function inlineTableKeys(value: string): string[] {
  const start = value.indexOf("{");
  if (start < 0) return [];
  let depth = 0;
  let quote: string | undefined;
  let end = -1;
  for (let index = start; index < value.length; index += 1) {
    const char = value[index];
    if (quote) {
      if (char === "\\" && quote === '"') index += 1;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  const inner = value.slice(start + 1, end < 0 ? undefined : end);

  const entries: string[] = [];
  let current = "";
  depth = 0;
  quote = undefined;
  for (const char of inner) {
    if (quote) {
      current += char;
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") depth -= 1;
    if (char === "," && depth === 0) {
      entries.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  entries.push(current);
  return entries
    .map((entry) => splitKeyPath(entry.split("=")[0] ?? "")[0] ?? "")
    .filter((key) => key.length > 0);
}

/**
 * Every MCP server named anywhere in the file, whatever TOML spelling is
 * used: table headers (single, array, quoted, spaced), dotted keys, and inline
 * tables under `[mcp_servers]` or at the top level.
 */
export function serverTables(text: string): string[] {
  const found = new Set<string>();
  let table: string[] = [];
  let multiline: string | undefined;
  let depth = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    if (multiline) {
      if (rawLine.includes(multiline)) multiline = undefined;
      continue;
    }
    const line = stripComment(rawLine).trim();
    if (line.length === 0) continue;
    if (depth > 0) {
      // Continuation of a multi-line array or inline table: never a header.
      depth += bracketDelta(line);
      continue;
    }
    if (line.startsWith("[")) {
      const array = line.startsWith("[[");
      const close = line.lastIndexOf(array ? "]]" : "]");
      const inner = array ? line.slice(2, close) : line.slice(1, close);
      table = splitKeyPath(inner);
      if (table[0] === "mcp_servers" && table[1]) found.add(table[1]);
      continue;
    }
    const equals = indexOutsideQuotes(line, "=");
    if (equals < 0) continue;
    const keyPath = [...table, ...splitKeyPath(line.slice(0, equals))];
    if (keyPath[0] === "mcp_servers" && keyPath[1]) found.add(keyPath[1]);
    const value = line.slice(equals + 1);
    // mcp_servers = { schnee = {...} } defines servers inside the value.
    if (keyPath.length === 1 && keyPath[0] === "mcp_servers") {
      for (const key of inlineTableKeys(value)) found.add(key);
    }
    for (const delimiter of ['"""', "'''"]) {
      if ((value.split(delimiter).length - 1) % 2 === 1) multiline = delimiter;
    }
    depth = Math.max(0, depth + bracketDelta(value));
  }
  return [...found].sort();
}

/**
 * Conservative check that appending a table cannot land inside an open
 * string, array or inline table. Anything suspicious refuses the write.
 */
function appendBlocker(text: string): string | undefined {
  for (const delimiter of ['"""', "'''"]) {
    if ((text.split(delimiter).length - 1) % 2 !== 0) {
      return "file ends inside a multi-line string";
    }
  }
  let depth = 0;
  for (const line of text.split("\n")) {
    const code = stripComment(line.replace(/"(?:[^"\\]|\\.)*"/g, "").replace(/'[^']*'/g, ""));
    for (const char of code) {
      if (char === "[" || char === "{") depth += 1;
      else if (char === "]" || char === "}") depth -= 1;
    }
  }
  return depth === 0 ? undefined : "file ends inside an array or inline table";
}

/**
 * Previews the MCP server registration without touching the file
 * (CLNT-CX-034). Existing configuration is preserved byte for byte, an
 * existing `schnee` entry in any spelling is never overwritten, and the file
 * is created only when absent.
 */
export function previewCodexMcpRegistration(
  cwd: string,
  options: CodexMcpRegistrationOptions = {},
): CodexMcpRegistration {
  const path = join(cwd, CODEX_CONFIG_FILE);
  const command = options.command ?? "schnee";
  const args = options.args ?? ["mcp"];
  const section = [
    "# Added by SchneeLearning: local knowledge search over stdio.",
    `[mcp_servers.${SCHNEE_MCP_SERVER}]`,
    `command = ${JSON.stringify(command)}`,
    `args = [${args.map((arg) => JSON.stringify(arg)).join(", ")}]`,
    "",
  ].join("\n");

  if (!existsSync(path)) {
    return { path, action: "create", existingServers: [], content: section };
  }
  const existing = readFileSync(path, "utf8");
  const servers = serverTables(existing);
  if (servers.includes(SCHNEE_MCP_SERVER)) {
    return { path, action: "already-registered", existingServers: servers };
  }
  const blocker = appendBlocker(existing);
  if (blocker) throw new Error(`refusing to modify ${CODEX_CONFIG_FILE}: ${blocker}`);
  const separator = existing.length === 0 || existing.endsWith("\n") ? "" : "\n";
  return {
    path,
    action: "append",
    existingServers: servers,
    content: `${existing}${separator}\n${section}`,
  };
}

export interface CodexMcpApplyResult {
  written: boolean;
  reason?: "no-consent" | "already-registered" | "symlink";
  registration: CodexMcpRegistration;
}

/**
 * Re-previews and then writes with explicit consent: client configuration is
 * never changed silently, and a change made after the preview is never
 * overwritten. The write is atomic and refuses to replace a symlink.
 */
export function applyCodexMcpRegistration(
  cwd: string,
  options: CodexMcpRegistrationOptions & { consent: boolean },
): CodexMcpApplyResult {
  if (!options.consent) {
    // No consent: report without reading or touching the file.
    return {
      written: false,
      reason: "no-consent",
      registration: {
        path: join(cwd, CODEX_CONFIG_FILE),
        action: "already-registered",
        existingServers: [],
      },
    };
  }
  const registration = previewCodexMcpRegistration(cwd, options);
  if (registration.action === "already-registered" || registration.content === undefined) {
    return { written: false, reason: "already-registered", registration };
  }
  const directory = dirname(registration.path);
  if (existsSync(registration.path) && lstatSync(registration.path).isSymbolicLink()) {
    return { written: false, reason: "symlink", registration };
  }
  // A symlinked .codex directory would write into its target (e.g. ~/.codex).
  if (existsSync(directory)) {
    const expected = join(realpathSync(cwd), relative(resolve(cwd), directory));
    if (realpathSync(directory) !== expected) {
      return { written: false, reason: "symlink", registration };
    }
  }
  // config.toml may hold MCP env secrets: never widen its permissions.
  const mode = existsSync(registration.path) ? statSync(registration.path).mode & 0o777 : 0o600;
  mkdirSync(directory, { recursive: true });
  const temporary = `${registration.path}.${process.pid}.tmp`;
  writeFileSync(temporary, registration.content, { encoding: "utf8", mode });
  chmodSync(temporary, mode);
  renameSync(temporary, registration.path);
  return { written: true, registration };
}

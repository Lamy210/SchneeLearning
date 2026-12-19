import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Project MCP configuration read by Codex (docs/specifications/client-adapters.md §6.1). */
export const CODEX_CONFIG_FILE = ".codex/config.toml";
export const SCHNEE_MCP_SERVER = "schnee";

export interface CodexMcpRegistrationOptions {
  /** Executable Codex starts; the installed CLI by default. */
  command?: string;
  args?: readonly string[];
}

export interface CodexMcpRegistration {
  path: string;
  action: "create" | "append" | "already-registered";
  /** Other `[mcp_servers.*]` tables already present; never touched. */
  existingServers: string[];
  /** What would be (or was) written; undefined when nothing changes. */
  content?: string;
}

function serverTables(text: string): string[] {
  return [...text.matchAll(/^\s*\[mcp_servers\.("?)([A-Za-z0-9_-]+)\1\]\s*$/gm)].map(
    (match) => match[2] as string,
  );
}

/**
 * Conservative check that appending a table cannot land inside an open
 * string, array or inline table. Anything suspicious refuses the write.
 */
function appendBlocker(text: string): string | undefined {
  for (const delimiter of ['"""', "'''"]) {
    const count = text.split(delimiter).length - 1;
    if (count % 2 !== 0) return "file ends inside a multi-line string";
  }
  let depth = 0;
  for (const line of text.split("\n")) {
    const code = line
      .replace(/#.*$/, "")
      .replace(/"(?:[^"\\]|\\.)*"/g, "")
      .replace(/'[^']*'/g, "");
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
 * existing `schnee` entry is never overwritten, and the file is created only
 * when absent.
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

/**
 * Writes the previewed registration only with explicit consent; client
 * configuration is never changed silently.
 */
export function applyCodexMcpRegistration(
  registration: CodexMcpRegistration,
  options: { consent: boolean },
): { written: boolean; reason?: "no-consent" | "already-registered" } {
  if (!options.consent) return { written: false, reason: "no-consent" };
  if (registration.action === "already-registered" || registration.content === undefined) {
    return { written: false, reason: "already-registered" };
  }
  mkdirSync(dirname(registration.path), { recursive: true });
  writeFileSync(registration.path, registration.content, "utf8");
  return { written: true };
}

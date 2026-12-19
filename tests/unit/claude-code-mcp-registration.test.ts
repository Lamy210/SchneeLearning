import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyClaudeCodeMcpRegistration,
  CLAUDE_MCP_CONFIG_FILE,
  previewClaudeCodeMcpRegistration,
  SCHNEE_MCP_SERVER,
} from "../../src/connect/claude-code/mcp.js";

describe("claude code MCP registration", () => {
  let dir: string;
  let configPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "schnee-claude-mcp-"));
    configPath = join(dir, CLAUDE_MCP_CONFIG_FILE);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("previews a new .mcp.json without touching it", () => {
    const registration = previewClaudeCodeMcpRegistration(dir);
    expect(registration.action).toBe("create");
    expect(registration.entry).toEqual({ command: "schnee", args: ["mcp"] });
    expect(JSON.parse(registration.content ?? "").mcpServers[SCHNEE_MCP_SERVER]).toEqual(
      registration.entry,
    );
    expect(() => readFileSync(configPath, "utf8")).toThrow();
  });

  it("merges into an existing file and preserves every other server and key", () => {
    const existing = {
      mcpServers: { other: { command: "npx", args: ["other"] } },
      custom: { keep: true },
    };
    writeFileSync(configPath, JSON.stringify(existing));
    const applied = applyClaudeCodeMcpRegistration(dir, { command: "/opt/schnee", consent: true });
    expect(applied.written).toBe(true);
    const written = JSON.parse(readFileSync(configPath, "utf8"));
    expect(written.custom).toEqual({ keep: true });
    expect(written.mcpServers.other).toEqual(existing.mcpServers.other);
    expect(written.mcpServers[SCHNEE_MCP_SERVER]).toEqual({
      command: "/opt/schnee",
      args: ["mcp"],
    });
  });

  it("never overwrites an existing schnee entry", () => {
    const existing = { mcpServers: { schnee: { command: "custom" } } };
    writeFileSync(configPath, JSON.stringify(existing));
    expect(previewClaudeCodeMcpRegistration(dir).action).toBe("already-registered");
    expect(applyClaudeCodeMcpRegistration(dir, { consent: true })).toEqual(
      expect.objectContaining({ written: false, reason: "already-registered" }),
    );
    expect(readFileSync(configPath, "utf8")).toBe(JSON.stringify(existing));
  });

  it("refuses invalid JSON and non-object server maps", () => {
    writeFileSync(configPath, "{ broken");
    expect(() => previewClaudeCodeMcpRegistration(dir)).toThrow(/invalid JSON/);
    writeFileSync(configPath, JSON.stringify({ mcpServers: ["array"] }));
    expect(() => previewClaudeCodeMcpRegistration(dir)).toThrow(/not an object/);
  });
});

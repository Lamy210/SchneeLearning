import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyCodexMcpRegistration,
  CODEX_CONFIG_FILE,
  previewCodexMcpRegistration,
  SCHNEE_MCP_SERVER,
} from "../../src/connect/codex/mcp.js";

describe("codex MCP registration", () => {
  let dir: string;
  let configPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "schnee-codex-mcp-"));
    configPath = join(dir, CODEX_CONFIG_FILE);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeConfig(text: string): void {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, text);
  }

  it("previews a new config without touching the file", () => {
    const registration = previewCodexMcpRegistration(dir);
    expect(registration.action).toBe("create");
    expect(registration.content).toContain(`[mcp_servers.${SCHNEE_MCP_SERVER}]`);
    expect(registration.content).toContain('command = "schnee"');
    expect(registration.content).toContain('args = ["mcp"]');
    expect(() => readFileSync(configPath, "utf8")).toThrow();
  });

  it("appends while preserving existing content byte for byte", () => {
    const existing = '[model]\nname = "gpt-5"\n\n[mcp_servers.context7]\ncommand = "npx"\n';
    writeConfig(existing);
    const registration = previewCodexMcpRegistration(dir, { command: "/opt/schnee" });
    expect(registration.action).toBe("append");
    expect(registration.existingServers).toEqual(["context7"]);
    expect(registration.content?.startsWith(existing)).toBe(true);
    expect(registration.content).toContain('command = "/opt/schnee"');

    expect(applyCodexMcpRegistration(registration, { consent: true })).toEqual({ written: true });
    expect(readFileSync(configPath, "utf8")).toBe(registration.content);
  });

  it("never overwrites an existing schnee entry", () => {
    const existing = '[mcp_servers.schnee]\ncommand = "custom"\n';
    writeConfig(existing);
    const registration = previewCodexMcpRegistration(dir);
    expect(registration.action).toBe("already-registered");
    expect(registration.content).toBeUndefined();
    expect(applyCodexMcpRegistration(registration, { consent: true })).toEqual({
      written: false,
      reason: "already-registered",
    });
    expect(readFileSync(configPath, "utf8")).toBe(existing);
  });

  it("requires consent before writing", () => {
    const registration = previewCodexMcpRegistration(dir);
    expect(applyCodexMcpRegistration(registration, { consent: false })).toEqual({
      written: false,
      reason: "no-consent",
    });
  });

  it("refuses to append inside an open string or array", () => {
    writeConfig('[model]\nprompt = """\nunterminated\n');
    expect(() => previewCodexMcpRegistration(dir)).toThrow(/multi-line string/);

    writeConfig('[mcp_servers.a]\nargs = [\n  "one",\n');
    expect(() => previewCodexMcpRegistration(dir)).toThrow(/array or inline table/);
  });

  it("treats a quoted server name as registered", () => {
    writeConfig('[mcp_servers."schnee"]\ncommand = "schnee"\n');
    expect(previewCodexMcpRegistration(dir).action).toBe("already-registered");
  });
});

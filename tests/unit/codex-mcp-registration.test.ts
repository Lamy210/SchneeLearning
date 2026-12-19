import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

    const applied = applyCodexMcpRegistration(dir, { command: "/opt/schnee", consent: true });
    expect(applied.written).toBe(true);
    expect(readFileSync(configPath, "utf8")).toBe(registration.content);
  });

  it("never overwrites an existing schnee entry", () => {
    const existing = '[mcp_servers.schnee]\ncommand = "custom"\n';
    writeConfig(existing);
    const registration = previewCodexMcpRegistration(dir);
    expect(registration.action).toBe("already-registered");
    expect(registration.content).toBeUndefined();
    expect(applyCodexMcpRegistration(dir, { consent: true })).toEqual({
      written: false,
      reason: "already-registered",
      registration: expect.objectContaining({ action: "already-registered" }),
    });
    expect(readFileSync(configPath, "utf8")).toBe(existing);
  });

  it("requires consent before writing", () => {
    const result = applyCodexMcpRegistration(dir, { consent: false });
    expect(result.written).toBe(false);
    expect(result.reason).toBe("no-consent");
    expect(() => readFileSync(configPath, "utf8")).toThrow();
  });

  it("recognizes every TOML spelling of an existing schnee server", () => {
    const forms = [
      'mcp_servers.schnee.command = "schnee"\n',
      '[mcp_servers]\nschnee = { command = "schnee" }\n',
      "[mcp_servers.'schnee']\ncommand = \"schnee\"\n",
      '[[mcp_servers.schnee]]\ncommand = "schnee"\n',
      '[ mcp_servers . schnee ] # spaced header\ncommand = "schnee"\n',
      '[mcp_servers]\nschnee.command = "schnee"\n',
    ];
    for (const form of forms) {
      writeConfig(form);
      expect(previewCodexMcpRegistration(dir).action, form).toBe("already-registered");
      // Applying is a no-op: the file is never rewritten with a duplicate table.
      expect(applyCodexMcpRegistration(dir, { consent: true }).written).toBe(false);
      expect(readFileSync(configPath, "utf8")).toBe(form);
    }
  });

  it("does not mistake a hash inside a string for a comment", () => {
    writeConfig('[mcp_servers.context7]\nargs = ["https://x/#frag"]\n');
    const registration = previewCodexMcpRegistration(dir);
    expect(registration.action).toBe("append");
    expect(registration.existingServers).toEqual(["context7"]);
  });

  it("re-previews at apply time and never overwrites a newer file", () => {
    expect(previewCodexMcpRegistration(dir).action).toBe("create");
    writeConfig('[mcp_servers.schnee]\ncommand = "newer"\n');
    const applied = applyCodexMcpRegistration(dir, { consent: true });
    expect(applied.written).toBe(false);
    expect(applied.reason).toBe("already-registered");
    expect(readFileSync(configPath, "utf8")).toBe('[mcp_servers.schnee]\ncommand = "newer"\n');
  });

  it("refuses to replace a symlinked config", () => {
    mkdirSync(dirname(configPath), { recursive: true });
    const target = join(dir, "dotfiles-config.toml");
    writeFileSync(target, "");
    symlinkSync(target, configPath);
    const applied = applyCodexMcpRegistration(dir, { consent: true });
    expect(applied.written).toBe(false);
    expect(applied.reason).toBe("symlink");
    expect(readFileSync(target, "utf8")).toBe("");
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

  it("recognizes an inline mcp_servers table", () => {
    writeConfig('mcp_servers = { schnee = { command = "schnee" }, other = { command = "x" } }\n');
    const registration = previewCodexMcpRegistration(dir);
    expect(registration.action).toBe("already-registered");
    expect(registration.existingServers).toEqual(["other", "schnee"]);
  });

  it("does not mistake a multi-line array continuation for a table header", () => {
    writeConfig('[mcp_servers]\nargs = [\n  [1],\n]\nschnee.command = "schnee"\n');
    expect(previewCodexMcpRegistration(dir).action).toBe("already-registered");
  });

  it("preserves the file mode because the config may hold secrets", () => {
    writeConfig('[model]\nname = "gpt-5"\n');
    chmodSync(configPath, 0o600);
    expect(applyCodexMcpRegistration(dir, { consent: true }).written).toBe(true);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
  });

  it("refuses a symlinked .codex directory", () => {
    const target = join(dir, "global-codex");
    mkdirSync(target);
    symlinkSync(target, join(dir, ".codex"));
    const applied = applyCodexMcpRegistration(dir, { consent: true });
    expect(applied.written).toBe(false);
    expect(applied.reason).toBe("symlink");
    expect(() => readFileSync(join(target, "config.toml"), "utf8")).toThrow();
  });

  it("reports no consent without reading a broken config", () => {
    writeConfig('[model]\nprompt = """\nunterminated\n');
    const applied = applyCodexMcpRegistration(dir, { consent: false });
    expect(applied).toEqual(expect.objectContaining({ written: false, reason: "no-consent" }));
  });
});

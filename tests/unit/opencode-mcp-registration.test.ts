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
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyOpencodeMcpRegistration,
  OPENCODE_CONFIG_FILE,
  OPENCODE_JSONC_FILE,
  previewOpencodeMcpRegistration,
  SCHNEE_MCP_SERVER,
} from "../../src/connect/opencode/mcp.js";

describe("opencode MCP registration", () => {
  let dir: string;
  let configPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "schnee-opencode-mcp-"));
    configPath = join(dir, OPENCODE_CONFIG_FILE);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("previews a new config without touching the file", () => {
    const registration = previewOpencodeMcpRegistration(dir);
    expect(registration.action).toBe("create");
    expect(registration.entry).toEqual({
      type: "local",
      command: ["schnee", "mcp"],
      enabled: true,
    });
    expect(JSON.parse(registration.content ?? "").mcp[SCHNEE_MCP_SERVER]).toEqual(
      registration.entry,
    );
    expect(() => readFileSync(configPath, "utf8")).toThrow();
  });

  it("keeps existing secrets out of the printable preview", () => {
    const secret = "sk-live-0123456789";
    writeFileSync(configPath, JSON.stringify({ provider: { apiKey: secret } }));
    const registration = previewOpencodeMcpRegistration(dir);
    // The entry is what the CLI prints; the full content carries the secret
    // only because the file must be written back unchanged.
    expect(JSON.stringify(registration.entry)).not.toContain(secret);
    expect(registration.content).toContain(secret);
  });

  it("merges into an existing config and keeps every other key", () => {
    const existing = {
      $schema: "https://opencode.ai/config.json",
      theme: "dark",
      permission: { skill: "ask" },
      mcp: { context7: { type: "remote", url: "https://example.test/mcp" } },
    };
    writeFileSync(configPath, JSON.stringify(existing, null, 2));
    const registration = previewOpencodeMcpRegistration(dir, { command: "/opt/schnee" });
    expect(registration.action).toBe("update");
    expect(registration.existingServers).toEqual(["context7"]);

    const applied = applyOpencodeMcpRegistration(dir, { command: "/opt/schnee", consent: true });
    expect(applied.written).toBe(true);
    const written = JSON.parse(readFileSync(configPath, "utf8"));
    expect(written.theme).toBe("dark");
    // Permissions are never changed by a registration.
    expect(written.permission).toEqual({ skill: "ask" });
    expect(written.mcp.context7).toEqual(existing.mcp.context7);
    expect(written.mcp[SCHNEE_MCP_SERVER].command).toEqual(["/opt/schnee", "mcp"]);
  });

  it("never overwrites an existing schnee entry", () => {
    const existing = { mcp: { schnee: { type: "remote", url: "https://custom.test" } } };
    writeFileSync(configPath, JSON.stringify(existing));
    const registration = previewOpencodeMcpRegistration(dir);
    expect(registration.action).toBe("already-registered");
    expect(registration.content).toBeUndefined();
    expect(applyOpencodeMcpRegistration(dir, { consent: true })).toEqual(
      expect.objectContaining({ written: false, reason: "already-registered" }),
    );
    expect(readFileSync(configPath, "utf8")).toBe(JSON.stringify(existing));
  });

  it("requires consent and preserves the file mode", () => {
    writeFileSync(configPath, "{}");
    chmodSync(configPath, 0o640);
    expect(applyOpencodeMcpRegistration(dir, { consent: false })).toEqual(
      expect.objectContaining({ written: false, reason: "no-consent" }),
    );
    expect(applyOpencodeMcpRegistration(dir, { consent: true }).written).toBe(true);
    expect(statSync(configPath).mode & 0o777).toBe(0o640);
  });

  it("refuses invalid JSON instead of replacing it", () => {
    writeFileSync(configPath, "{ not json");
    expect(() => previewOpencodeMcpRegistration(dir)).toThrow(/invalid JSON/);
    expect(readFileSync(configPath, "utf8")).toBe("{ not json");
  });

  it("refuses shapes it cannot merge safely", () => {
    for (const text of ["[]", "null", '"text"', '{"mcp": "ab"}', '{"mcp": []}', '{"mcp": null}']) {
      writeFileSync(configPath, text);
      expect(() => previewOpencodeMcpRegistration(dir), text).toThrow();
      expect(readFileSync(configPath, "utf8")).toBe(text);
    }
  });

  it("accepts a UTF-8 BOM without writing it back", () => {
    writeFileSync(configPath, `\uFEFF${JSON.stringify({ theme: "dark" })}`);
    const applied = applyOpencodeMcpRegistration(dir, { consent: true });
    expect(applied.written).toBe(true);
    const written = readFileSync(configPath, "utf8");
    expect(written.startsWith("\uFEFF")).toBe(false);
    expect(JSON.parse(written).theme).toBe("dark");
  });

  it("does not rewrite opencode.jsonc automatically", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, OPENCODE_JSONC_FILE), "{\n  // comment\n}\n");
    expect(() => previewOpencodeMcpRegistration(dir)).toThrow(/opencode\.jsonc/);
  });

  it("refuses a symlinked or dangling-symlink config", () => {
    const target = join(dir, "dotfiles.json");
    writeFileSync(target, "{}");
    symlinkSync(target, configPath);
    expect(applyOpencodeMcpRegistration(dir, { consent: true })).toEqual(
      expect.objectContaining({ written: false, reason: "symlink" }),
    );
    expect(readFileSync(target, "utf8")).toBe("{}");

    rmSync(configPath);
    symlinkSync(join(dir, "missing.json"), configPath);
    expect(applyOpencodeMcpRegistration(dir, { consent: true })).toEqual(
      expect.objectContaining({ written: false, reason: "symlink" }),
    );
  });

  it("re-previews at apply time so a newer edit is merged, not lost", () => {
    writeFileSync(configPath, "{}");
    previewOpencodeMcpRegistration(dir);
    writeFileSync(configPath, JSON.stringify({ theme: "light" }));
    expect(applyOpencodeMcpRegistration(dir, { consent: true }).written).toBe(true);
    const written = JSON.parse(readFileSync(configPath, "utf8"));
    expect(written.theme).toBe("light");
    expect(written.mcp[SCHNEE_MCP_SERVER].enabled).toBe(true);
  });
});

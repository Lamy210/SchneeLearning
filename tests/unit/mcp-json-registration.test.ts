import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyJsonMcpRegistration,
  previewJsonMcpRegistration,
} from "../../src/connect/shared/mcp-json.js";

describe("shared JSON MCP registration", () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "schnee-mcp-json-"));
    path = join(dir, "config.json");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const options = () => ({
    path,
    serversKey: "mcpServers",
    serverName: "schnee",
    entry: { command: "schnee", args: ["mcp"] },
  });

  it("creates the servers key and keeps the initial content", () => {
    const registration = previewJsonMcpRegistration({ ...options(), initial: { $schema: "x" } });
    expect(registration.action).toBe("create");
    expect(JSON.parse(registration.content ?? "")).toEqual({
      $schema: "x",
      mcpServers: { schnee: { command: "schnee", args: ["mcp"] } },
    });
  });

  it("preserves the key order of an existing file", () => {
    writeFileSync(path, JSON.stringify({ zeta: 1, alpha: 2, mcpServers: { other: {} } }));
    const registration = previewJsonMcpRegistration(options());
    const written = JSON.parse(registration.content ?? "") as Record<string, unknown>;
    expect(Object.keys(written)).toEqual(["zeta", "alpha", "mcpServers"]);
    expect(Object.keys(written.mcpServers as object)).toEqual(["other", "schnee"]);
  });

  it("never pollutes prototypes through __proto__ keys", () => {
    writeFileSync(path, '{"__proto__": {"polluted": true}, "mcpServers": {}}');
    expect(previewJsonMcpRegistration(options()).action).toBe("update");
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty("polluted");
  });

  it("normalizes duplicate keys like JSON.parse (last wins)", () => {
    writeFileSync(path, '{"theme": "dark", "theme": "light"}');
    const registration = previewJsonMcpRegistration(options());
    expect(JSON.parse(registration.content ?? "").theme).toBe("light");
  });

  it("refuses an empty or invalid file instead of replacing it", () => {
    for (const text of ["", "   ", "null", "[]", '{"mcpServers": []}', '{"mcpServers": null}']) {
      writeFileSync(path, text);
      expect(() => previewJsonMcpRegistration(options()), text).toThrow();
      expect(readFileSync(path, "utf8")).toBe(text);
    }
  });

  it("does not write without consent and reports no-consent", () => {
    const result = applyJsonMcpRegistration({ ...options(), consent: false });
    expect(result.written).toBe(false);
    expect(result.reason).toBe("no-consent");
  });
});

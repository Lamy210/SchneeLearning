import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveSchneePath } from "../../src/memory/git/paths.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("resolveSchneePath", () => {
  it("rejects escaping paths", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-path-"));
    expect(() => resolveSchneePath(dir as string, "..", "outside")).toThrow(/escapes/);
  });

  it("resolves governance paths", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-path-"));
    const path = resolveSchneePath(
      dir as string,
      "governance",
      "org__repo",
      "approvals",
      "ap.json",
    );
    expect(path).toContain(join(".schnee", "governance", "org__repo"));
  });
});

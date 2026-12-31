import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { atomicWriteJson } from "../../src/memory/git/atomic.js";
import { canonicalJson } from "../../src/shared/hash.js";

describe("atomicWriteJson", () => {
  let dir: string;

  beforeEach(() => {
    dir = join(tmpdir(), `schnee-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  it("writes deterministic bytes matching canonicalJson (GOV-001)", () => {
    const record = { z: 1, a: { d: 2, c: 3 }, m: "test" };
    const path = join(dir, "record.json");
    atomicWriteJson(path, record);
    const written = readFileSync(path, "utf8");
    expect(written).toBe(`${canonicalJson(record)}\n`);
  });

  it("produces identical bytes for same content with different key insertion order (GOV-001)", () => {
    const path1 = join(dir, "r1.json");
    const path2 = join(dir, "r2.json");
    atomicWriteJson(path1, { b: 2, a: 1 });
    atomicWriteJson(path2, { a: 1, b: 2 });
    const bytes1 = readFileSync(path1);
    const bytes2 = readFileSync(path2);
    expect(bytes1.equals(bytes2)).toBe(true);
  });

  it("rejects secret-like content before writing (GOV-007)", () => {
    const path = join(dir, "secret.json");
    expect(() => atomicWriteJson(path, { apiKey: "sk_live_abc123" })).toThrow(
      /secret-like content/,
    );
    expect(existsSync(path)).toBe(false);
  });
});

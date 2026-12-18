import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig, loadConfig, parseConfig, scopeRefSchema } from "../../src/shared/config.js";

describe("config", () => {
  it("provides safe defaults", () => {
    const config = defaultConfig();
    expect(config.privacy.sendToExternalLlm).toBe(false);
    expect(config.learning.llm).toBe("none");
    expect(config.retrieval.limit).toBe(10);
    expect(config.retention.eventsDays).toBe(90);
  });

  it("rejects an organization scope without orgId", () => {
    const result = scopeRefSchema.safeParse({ level: "organization" });
    expect(result.success).toBe(false);
  });

  it("requires an expiry for session scope", () => {
    const result = scopeRefSchema.safeParse({ level: "session", sessionId: "ses_1" });
    expect(result.success).toBe(false);
    expect(
      scopeRefSchema.safeParse({
        level: "session",
        sessionId: "ses_1",
        expiresAt: "2026-12-18T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("rejects an invalid classification", () => {
    expect(() => parseConfig({ privacy: { classification: "D9" } })).toThrow();
  });
});

describe("loadConfig", () => {
  it("reads schnee.config.json and falls back to defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), "schnee-config-"));
    try {
      expect(loadConfig(dir).retrieval.limit).toBe(10);
      writeFileSync(
        join(dir, "schnee.config.json"),
        JSON.stringify({ organizationId: "org-a", repositoryId: "repo-a" }),
      );
      const config = loadConfig(dir);
      expect(config.organizationId).toBe("org-a");
      expect(config.repositoryId).toBe("repo-a");
      expect(config.privacy.sendToExternalLlm).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

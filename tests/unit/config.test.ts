import { describe, expect, it } from "vitest";
import { defaultConfig, parseConfig, scopeRefSchema } from "../../src/shared/config.js";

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

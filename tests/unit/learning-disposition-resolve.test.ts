import { describe, expect, it } from "vitest";
import { resolveCandidateDisposition } from "../../src/learning/candidates.js";
import type { ExistingKnowledgeSummary } from "../../src/learning/evidence.js";

const EXISTING: ExistingKnowledgeSummary[] = [
  {
    id: "kn_001",
    statement: "Always use strict mode in TypeScript",
    normalizedText: "always use strict mode in typescript",
  },
  {
    id: "kn_002",
    statement: "Prefer const over let for variables",
    normalizedText: "prefer const over let for variables",
  },
];

describe("resolveCandidateDisposition (LEARN-085)", () => {
  it("returns duplicate for exact normalized match", () => {
    const result = resolveCandidateDisposition("Always use strict mode in TypeScript", EXISTING);
    expect(result.relation).toBe("duplicate");
    expect(result.targetIds).toContain("kn_001");
  });

  it("returns duplicate for case-insensitive match", () => {
    const result = resolveCandidateDisposition("ALWAYS USE STRICT MODE IN TYPESCRIPT", EXISTING);
    expect(result.relation).toBe("duplicate");
    expect(result.targetIds).toContain("kn_001");
  });

  it("returns merge for near-duplicate above threshold", () => {
    // Same tokens except one word differs
    const result = resolveCandidateDisposition("always use strict mode in javascript", EXISTING);
    // Should detect near-duplicate with kn_001
    expect(["merge", "duplicate"]).toContain(result.relation);
    expect(result.targetIds.length).toBeGreaterThan(0);
  });

  it("returns merge for substring containment", () => {
    // "use strict" is contained in "always use strict mode in typescript"
    const result = resolveCandidateDisposition("use strict", EXISTING);
    expect(result.relation).toBe("merge");
    expect(result.targetIds).toContain("kn_001");
  });

  it("returns independent for unrelated statement", () => {
    const result = resolveCandidateDisposition("Never mutate state directly in React", EXISTING);
    expect(result.relation).toBe("independent");
    expect(result.targetIds).toHaveLength(0);
  });

  it("returns independent for empty existing records", () => {
    const result = resolveCandidateDisposition("some lesson", []);
    expect(result.relation).toBe("independent");
    expect(result.targetIds).toHaveLength(0);
  });
});

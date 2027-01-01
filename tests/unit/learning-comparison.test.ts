import { describe, expect, it } from "vitest";
import {
  findNearDuplicates,
  jaccardSimilarity,
  NEAR_DUPLICATE_THRESHOLD,
} from "../../src/learning/evidence.js";

describe("jaccardSimilarity (LEARN-085)", () => {
  it("returns 1 for identical texts", () => {
    expect(jaccardSimilarity("always use strict mode", "always use strict mode")).toBe(1);
  });

  it("returns 1 for case-insensitive match", () => {
    expect(jaccardSimilarity("Always Use Strict", "always use strict")).toBe(1);
  });

  it("returns 0 for completely different texts", () => {
    expect(jaccardSimilarity("alpha beta gamma", "delta epsilon zeta")).toBe(0);
  });

  it("computes partial overlap correctly", () => {
    // {a,b,c} vs {b,c,d} → intersection=2, union=4 → 0.5
    expect(jaccardSimilarity("a b c", "b c d")).toBe(0.5);
  });

  it("returns 0 for empty inputs", () => {
    expect(jaccardSimilarity("", "")).toBe(0);
    expect(jaccardSimilarity("text", "")).toBe(0);
    expect(jaccardSimilarity("", "text")).toBe(0);
  });

  it("handles whitespace normalization", () => {
    expect(jaccardSimilarity("  a   b  ", "a b")).toBe(1);
  });
});

describe("findNearDuplicates (LEARN-085)", () => {
  const existing = [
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
    {
      id: "kn_003",
      statement: "Never mutate state directly in React",
      normalizedText: "never mutate state directly in react",
    },
  ];

  it("finds near-duplicate above threshold", () => {
    // Exact match → similarity 1.0
    const matches = findNearDuplicates("Always use strict mode in TypeScript", existing);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.targetId).toBe("kn_001");
    expect(matches[0]?.similarity).toBe(1);
  });

  it("finds partial overlap above default threshold", () => {
    // "always use strict mode in javascript" vs "always use strict mode in typescript"
    // tokens: {always,use,strict,mode,in,javascript} vs {always,use,strict,mode,in,typescript}
    // intersection=5, union=7 → ~0.714
    const matches = findNearDuplicates("always use strict mode in javascript", existing);
    expect(matches.length).toBeGreaterThanOrEqual(1);
    expect(matches[0]?.targetId).toBe("kn_001");
    expect(matches[0]?.similarity).toBeGreaterThan(NEAR_DUPLICATE_THRESHOLD);
  });

  it("excludes matches below threshold", () => {
    // Completely unrelated
    const matches = findNearDuplicates("deploy to production on Fridays", existing);
    expect(matches).toHaveLength(0);
  });

  it("respects custom threshold", () => {
    // With threshold 0.9, partial overlap should not match
    const matches = findNearDuplicates("always use strict mode in javascript", existing, 0.9);
    expect(matches).toHaveLength(0);
  });

  it("returns empty for empty candidate", () => {
    const matches = findNearDuplicates("", existing);
    expect(matches).toHaveLength(0);
  });

  it("sorts by similarity descending", () => {
    const extended = [
      ...existing,
      {
        id: "kn_004",
        statement: "Always use strict mode",
        normalizedText: "always use strict mode",
      },
    ];
    // "always use strict mode in typescript files" should match kn_001 and kn_004
    const matches = findNearDuplicates("always use strict mode in typescript files", extended, 0.5);
    if (matches.length >= 2) {
      expect(matches[0]!.similarity).toBeGreaterThanOrEqual(matches[1]!.similarity);
    }
  });
});

import { describe, expect, it } from "vitest";
import { detectContradictions } from "../../src/learning/evidence.js";
import { resolveCandidateDisposition } from "../../src/learning/candidates.js";
import type { ExistingKnowledgeSummary } from "../../src/learning/evidence.js";

const EXISTING: ExistingKnowledgeSummary[] = [
  {
    id: "kn_001",
    statement: "Always use strict mode in TypeScript files",
    normalizedText: "always use strict mode in typescript files",
  },
  {
    id: "kn_002",
    statement: "Never mutate state directly in React components",
    normalizedText: "never mutate state directly in react components",
  },
];

describe("detectContradictions (LEARN-086)", () => {
  it("detects negation-based contradiction", () => {
    const result = detectContradictions(
      "Do not use strict mode in TypeScript files",
      EXISTING,
    );
    expect(result).toContain("kn_001");
  });

  it("detects affirmation contradicting a negation", () => {
    const result = detectContradictions(
      "Mutate state directly in React components for performance",
      EXISTING,
    );
    expect(result).toContain("kn_002");
  });

  it("returns empty for non-contradictory statements", () => {
    const result = detectContradictions(
      "Use const declarations by default",
      EXISTING,
    );
    expect(result).toEqual([]);
  });

  it("returns empty for unrelated topics even with negation", () => {
    const result = detectContradictions(
      "Never use eval in production code",
      EXISTING,
    );
    expect(result).toEqual([]);
  });

  it("handles Japanese negation patterns", () => {
    const jpExisting: ExistingKnowledgeSummary[] = [
      {
        id: "kn_jp_001",
        statement: "テストファイルには日本語コメントを使用する",
        normalizedText: "テストファイルには日本語コメントを使用する",
      },
    ];
    const result = detectContradictions(
      "テストファイルに日本語コメントを使用してはいけない",
      jpExisting,
    );
    expect(result).toContain("kn_jp_001");
  });
});

describe("resolveCandidateDisposition with contradictions", () => {
  it("returns contradicts relation when contradiction detected", () => {
    const result = resolveCandidateDisposition(
      "Do not use strict mode in TypeScript files",
      EXISTING,
    );
    expect(result.relation).toBe("contradicts");
    expect(result.targetIds).toContain("kn_001");
  });

  it("prioritizes exact match over contradiction", () => {
    const result = resolveCandidateDisposition(
      "Always use strict mode in TypeScript files",
      EXISTING,
    );
    // Exact match → duplicate takes priority
    expect(result.relation).toBe("duplicate");
  });

  it("returns independent when no contradiction or match", () => {
    const result = resolveCandidateDisposition(
      "Prefer functional programming patterns",
      EXISTING,
    );
    expect(result.relation).toBe("independent");
    expect(result.targetIds).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import {
  aggregateOccurrence,
  assertLearnerWritable,
  candidateKindFor,
  classify,
  fingerprintOf,
  isFlakyCandidate,
  normalizeFile,
  normalizeMessage,
  recurrenceOf,
} from "../../src/quality/diagnostic.js";

describe("diagnostic normalization", () => {
  it("normalizes volatile message parts", () => {
    const a = normalizeMessage("Cannot find module '/tmp/x123/src/a.ts' at line 42");
    const b = normalizeMessage("Cannot find module '/tmp/y999/src/b.ts' at line 7");
    expect(a).toBe(b);
    expect(a).toContain("<path>");
    expect(a).toContain("<n>");
  });

  it("makes files repository relative", () => {
    expect(normalizeFile("/repo/src/a.ts", "/repo")).toBe("src/a.ts");
    expect(normalizeFile("C:\\repo\\src\\a.ts", "C:\\repo")).toBe("src/a.ts");
  });

  it("gives equal problems the same fingerprint", () => {
    const one = fingerprintOf(
      {
        source: "tsc",
        code: "TS2345",
        severity: "error",
        message: "bad arg 1",
        file: "/repo/a.ts",
      },
      "/repo",
    );
    const two = fingerprintOf(
      {
        source: "tsc",
        code: "TS2345",
        severity: "error",
        message: "bad arg 2",
        file: "/repo/a.ts",
      },
      "/repo",
    );
    expect(one).toBe(two);
  });
});

describe("classification", () => {
  it("classifies sources", () => {
    expect(classify({ source: "biome", ruleId: "format", severity: "error", message: "x" })).toBe(
      "format-only",
    );
    expect(
      classify({
        source: "biome",
        ruleId: "lint/suspicious/noExplicitAny",
        severity: "error",
        message: "x",
      }),
    ).toBe("semantic-lint");
    expect(classify({ source: "tsc", code: "TS2345", severity: "error", message: "x" })).toBe(
      "type-error",
    );
    expect(classify({ source: "vitest", severity: "error", message: "x" })).toBe("test-failure");
    expect(classify({ source: "review", severity: "warning", message: "API key leaked" })).toBe(
      "security",
    );
  });

  it("never learns from format-only and mechanical diagnostics", () => {
    expect(candidateKindFor("format-only")).toBeNull();
    expect(candidateKindFor("mechanical-lint")).toBeNull();
    expect(candidateKindFor("semantic-lint")).toBe("quality_rule_candidate");
    expect(candidateKindFor("test-failure")).toBe("regression_test_candidate");
  });
});

describe("occurrence aggregation", () => {
  it("counts, tracks sessions and first/last times", () => {
    const first = aggregateOccurrence(undefined, {
      fingerprint: "f",
      sessionId: "s1",
      at: "2026-12-18T00:00:00.000Z",
      outcome: "failed",
    });
    const second = aggregateOccurrence(first, {
      fingerprint: "f",
      sessionId: "s2",
      at: "2026-12-18T01:00:00.000Z",
      outcome: "failed",
    });
    expect(second.count).toBe(2);
    expect(second.sessions).toEqual(["s1", "s2"]);
    expect(second.firstSeenAt).toBe("2026-12-18T00:00:00.000Z");
    expect(second.lastSeenAt).toBe("2026-12-18T01:00:00.000Z");
    expect(recurrenceOf(second)).toBe("recurring");
  });

  it("detects flaky candidates from alternating outcomes", () => {
    let state = aggregateOccurrence(undefined, {
      fingerprint: "f",
      sessionId: "s1",
      at: "t1",
      outcome: "failed",
    });
    for (const outcome of ["passed", "failed", "passed"] as const) {
      state = aggregateOccurrence(state, { fingerprint: "f", sessionId: "s1", at: "t", outcome });
    }
    expect(isFlakyCandidate(state)).toBe(true);
    expect(recurrenceOf(state)).toBe("unknown");
  });
});

describe("approval boundary", () => {
  it("rejects control-plane writes", () => {
    expect(() => assertLearnerWritable("biome.json")).toThrow();
    expect(() => assertLearnerWritable("config/.lefthook.yml")).toThrow();
    expect(() => assertLearnerWritable(".schnee/policies/p.json")).toThrow();
    expect(() => assertLearnerWritable(".git/hooks/pre-commit")).toThrow();
  });

  it("allows knowledge paths", () => {
    expect(() => assertLearnerWritable(".schnee/knowledge/lesson/kn_1/1.json")).not.toThrow();
  });
});

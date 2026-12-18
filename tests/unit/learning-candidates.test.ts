import { describe, expect, it } from "vitest";
import {
  type CandidateLlmPort,
  extractCandidates,
  extractCandidatesWithLlm,
} from "../../src/learning/candidates.js";
import { extractSignals } from "../../src/learning/extract.js";

const signal = (
  kind: Parameters<typeof extractCandidates>[0][number]["kind"],
  strength: number,
  ids: string[],
) => ({
  kind,
  strength,
  reason: `${kind} reason`,
  eventIds: ids,
});

describe("candidate extraction", () => {
  it("produces nothing for a single format-only diagnostic", () => {
    const signals = extractSignals([
      { id: "e1", type: "lint.diagnostic", trust: "T1", payload: { ruleId: "format" } },
    ]);
    expect(extractCandidates(signals)).toEqual([]);
  });

  it("maps rules to candidate kinds with importance factors", () => {
    const candidates = extractCandidates([
      signal("explicit-correction", 0.7, ["e1"]),
      signal("fail-then-pass", 0.6, ["e2"]),
    ]);
    expect(candidates.map((candidate) => candidate.kind)).toEqual([
      "lesson",
      "regression_test_candidate",
    ]);
    const lesson = candidates.find((candidate) => candidate.kind === "lesson");
    expect(lesson?.importance.score).toBeGreaterThan(0);
    expect(lesson?.importance.factors.length).toBeGreaterThanOrEqual(2);
  });

  it("merges signals of the same kind into one candidate", () => {
    const candidates = extractCandidates([
      signal("review", 0.4, ["e1"]),
      signal("review", 0.5, ["e2"]),
    ]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.eventIds).toEqual(["e1", "e2"]);
  });

  it("works without an LLM and records the degradation", async () => {
    const result = await extractCandidatesWithLlm(
      { episodeId: "ep_1", signals: [signal("revert", 0.8, ["e1"])] },
      undefined,
    );
    expect(result.candidates).toHaveLength(1);
    expect(result.budget).toEqual(
      expect.objectContaining({ degraded: true, reasons: ["llm-disabled"], used: 0 }),
    );
  });

  it("uses the LLM within budget and merges its proposal", async () => {
    const llm: CandidateLlmPort = {
      propose: async () => ({ title: "wrap retries", kind: "skill" }),
    };
    const result = await extractCandidatesWithLlm(
      { episodeId: "ep_1", signals: [signal("revert", 0.8, ["e1"])] },
      llm,
      { maxCalls: 1 },
    );
    expect(result.budget.used).toBe(1);
    expect(result.budget.degraded).toBe(false);
    expect(result.candidates.map((candidate) => candidate.kind)).toContain("skill");
  });
});

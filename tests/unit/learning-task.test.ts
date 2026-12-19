import { describe, expect, it } from "vitest";
import { LEARNING_CONDITIONS } from "../../src/eval/learning.js";
import {
  learningTaskHash,
  parseLearningTaskDefinition,
  TASK_CONDITION_IDS,
} from "../../src/eval/learning-task.js";

const SHA = "a".repeat(40);

function task(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    id: "LB-TASK-0001",
    split: "dev",
    repo: { url: "https://github.com/Lamy210/SchneeLearning.git", initialSha: SHA },
    objective: "Retrieval returns the relevant lesson",
    prompt: "Fix the failing search test",
    expected: { result: "All tests pass", tests: ["bun test"] },
    grading: {
      automatic: [{ id: "tests", weight: 2, criteria: "bun test exits 0" }],
      human: [{ id: "quality", weight: 1, criteria: "the fix is minimal and idiomatic" }],
    },
    conditions: ["A", "B", "C"],
    ...overrides,
  };
}

describe("learning task definition", () => {
  it("parses a minimal task and applies defaults", () => {
    const parsed = parseLearningTaskDefinition(task());
    expect(parsed.expected.forbiddenChanges).toEqual([]);
    expect(parsed.expected.tests).toEqual(["bun test"]);
    // Conditions are a sorted set: order in the definition does not matter.
    expect(parsed.conditions).toEqual(["A", "B", "C"]);
    // The task schema covers exactly the evaluator's conditions.
    expect([...TASK_CONDITION_IDS].sort()).toEqual(
      LEARNING_CONDITIONS.map((condition) => condition.id).sort(),
    );
  });

  it("accepts SHA-256 repository ids and normalizes hex case", () => {
    const parsed = parseLearningTaskDefinition(
      task({ repo: { url: "https://example.test/repo", initialSha: "B".repeat(64) } }),
    );
    expect(parsed.repo.initialSha).toBe("b".repeat(64));
  });

  it("rejects an unpinned or malformed starting commit", () => {
    for (const initialSha of ["", "main", "abc123", "g".repeat(40)]) {
      expect(() => parseLearningTaskDefinition(task({ repo: { url: "u", initialSha } }))).toThrow();
    }
  });

  it("rejects duplicate grading ids and empty grading", () => {
    expect(() =>
      parseLearningTaskDefinition(
        task({
          grading: {
            automatic: [{ id: "dup", weight: 1, criteria: "a" }],
            human: [{ id: "dup", weight: 1, criteria: "b" }],
          },
        }),
      ),
    ).toThrow(/duplicate grading id/);
    expect(() => parseLearningTaskDefinition(task({ grading: { automatic: [] } }))).toThrow();
  });

  it("rejects empty, duplicated or unknown conditions", () => {
    expect(() => parseLearningTaskDefinition(task({ conditions: [] }))).toThrow();
    expect(() => parseLearningTaskDefinition(task({ conditions: ["A", "A"] }))).toThrow(/unique/);
    expect(() => parseLearningTaskDefinition(task({ conditions: ["Z"] }))).toThrow();
  });

  it("rejects unknown fields instead of silently dropping them", () => {
    expect(() => parseLearningTaskDefinition({ ...task(), tuningNotes: "x" })).toThrow();
    expect(() =>
      parseLearningTaskDefinition({ ...task(), expected: { result: "r", leak: true } }),
    ).toThrow();
  });

  it("rejects non-positive weights and duplicate ids inside one group", () => {
    for (const weight of [0, -1]) {
      expect(() =>
        parseLearningTaskDefinition(
          task({ grading: { automatic: [{ id: "a", weight, criteria: "c" }], human: [] } }),
        ),
      ).toThrow();
    }
    expect(() =>
      parseLearningTaskDefinition(
        task({
          grading: {
            automatic: [
              { id: "same", weight: 1, criteria: "a" },
              { id: "same", weight: 1, criteria: "b" },
            ],
            human: [{ id: "h", weight: 1, criteria: "c" }],
          },
        }),
      ),
    ).toThrow(/duplicate grading id/);
  });

  it("validates identity, split, version and limits", () => {
    for (const overrides of [
      { id: "not-a-task" },
      { split: "prod" },
      { schemaVersion: 2 },
      { limits: { timeoutMs: 0 } },
      { limits: { timeoutMs: 1000, maxTurns: -1 } },
    ]) {
      expect(() => parseLearningTaskDefinition(task(overrides))).toThrow();
    }
    expect(
      parseLearningTaskDefinition(task({ limits: { timeoutMs: 1000, maxTurns: 5 } })).limits,
    ).toEqual({ timeoutMs: 1000, maxTurns: 5 });
  });

  it("requires human grading criteria", () => {
    expect(() =>
      parseLearningTaskDefinition(
        task({ grading: { automatic: [{ id: "a", weight: 1, criteria: "c" }] } }),
      ),
    ).toThrow();
  });

  it("hashes tasks stably, independent of key order", () => {
    const first = parseLearningTaskDefinition(task());
    const reordered = parseLearningTaskDefinition(
      Object.fromEntries(Object.entries(task()).reverse()),
    );
    expect(learningTaskHash(reordered)).toBe(learningTaskHash(first));
    expect(learningTaskHash(first)).toMatch(/^[a-f0-9]{64}$/);
    expect(learningTaskHash(parseLearningTaskDefinition(task({ split: "test" })))).not.toBe(
      learningTaskHash(first),
    );
  });
});

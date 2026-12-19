import { describe, expect, it } from "vitest";
import { LEARNING_CONDITIONS } from "../../src/eval/learning.js";
import {
  assertLearningTaskSplit,
  checkLearningTaskSplit,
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

describe("learning task split and leakage", () => {
  const dev = () => parseLearningTaskDefinition(task());
  const test = (overrides: Record<string, unknown> = {}) =>
    parseLearningTaskDefinition(
      task({
        id: "LB-TASK-0002",
        split: "test",
        objective: "Filter lessons by scope",
        prompt: "Implement the missing scope filter",
        ...overrides,
      }),
    );

  it("accepts a separated dev/test suite", () => {
    const report = checkLearningTaskSplit([dev(), test()]);
    expect(report.dev).toHaveLength(1);
    expect(report.test).toHaveLength(1);
    expect(report.problems).toEqual([]);
  });

  it("flags duplicate ids and identical content across splits", () => {
    expect(checkLearningTaskSplit([dev(), dev()]).problems).toContain(
      "duplicate task id: LB-TASK-0001",
    );
    const identical = checkLearningTaskSplit([
      dev(),
      test({
        objective: "Retrieval returns the relevant lesson",
        prompt: "Fix the failing search test",
      }),
    ]);
    expect(identical.problems.some((problem) => problem.startsWith("identical task content"))).toBe(
      true,
    );
  });

  it("flags near duplicates that only share a prompt or objective", () => {
    const sharedPrompt = checkLearningTaskSplit([
      dev(),
      test({ prompt: "Fix the failing search test!", objective: "Something else" }),
    ]);
    expect(sharedPrompt.problems).toContain("prompt shared by tasks: LB-TASK-0001, LB-TASK-0002");
    const sharedObjective = checkLearningTaskSplit([
      dev(),
      test({ prompt: "Something else", objective: "Retrieval returns the relevant lesson" }),
    ]);
    expect(sharedObjective.problems).toContain(
      "objective shared by tasks: LB-TASK-0001, LB-TASK-0002",
    );
    // Within one split, too.
    const sameSplit = checkLearningTaskSplit([
      dev(),
      parseLearningTaskDefinition(task({ id: "LB-TASK-0003" })),
    ]);
    expect(sameSplit.problems).toContain("prompt shared by tasks: LB-TASK-0001, LB-TASK-0003");
  });

  it("detects evaluation content in the training data", () => {
    const report = checkLearningTaskSplit([dev(), test()], {
      trainingData: [
        "The session discussed LB-TASK-0002 and retried",
        "Implement the missing scope filter",
        "unrelated notes",
      ],
    });
    expect(report.problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining("training data #0 contains LB-TASK-0002"),
        expect.stringContaining("training data #1 contains LB-TASK-0002"),
      ]),
    );
    expect(report.problems.some((problem) => problem.includes("unrelated notes"))).toBe(false);
  });

  it("reports a missing test split and throws through the assertion", () => {
    expect(checkLearningTaskSplit([dev()]).problems).toContain(
      "no test tasks: the final split is empty",
    );
    expect(() => assertLearningTaskSplit([dev()])).toThrow(/no test tasks/);
    expect(assertLearningTaskSplit([dev(), test()]).problems).toEqual([]);
  });

  it("matches ids on word boundaries and ignores needles that are too short", () => {
    expect(
      checkLearningTaskSplit([dev(), test()], { trainingData: ["LB-TASK-00010 was fixed"] })
        .problems,
    ).toEqual([]);
    const short = parseLearningTaskDefinition(task({ id: "LB-TASK-0003", prompt: "x" }));
    expect(
      checkLearningTaskSplit([short, test()], { trainingData: ["nothing to see here"] }).problems,
    ).toEqual([]);
  });

  it("scans the expected result and grading criteria for leaks", () => {
    const result = checkLearningTaskSplit([dev(), test()], {
      trainingData: ["All tests pass"],
    });
    expect(result.problems.some((problem) => problem.includes("(expected result)"))).toBe(true);
    const grading = checkLearningTaskSplit([dev(), test()], {
      trainingData: ["the fix is minimal and idiomatic"],
    });
    expect(grading.problems.some((problem) => problem.includes("(grading quality)"))).toBe(true);
  });

  it("treats order-only differences as identical content", () => {
    const first = parseLearningTaskDefinition(
      task({ id: "LB-TASK-0001", expected: { result: "r", tests: ["bun test", "bun run check"] } }),
    );
    const second = parseLearningTaskDefinition(
      task({
        id: "LB-TASK-0002",
        split: "test",
        expected: { result: "r", tests: ["bun run check", "bun test"] },
      }),
    );
    expect(
      checkLearningTaskSplit([first, second]).problems.some((problem) =>
        problem.startsWith("identical task content"),
      ),
    ).toBe(true);
  });

  it("handles empty inputs and per-task checks", () => {
    expect(checkLearningTaskSplit([]).problems).toEqual([
      "no test tasks: the final split is empty",
    ]);
    expect(checkLearningTaskSplit([], { requireBothSplits: false }).problems).toEqual([]);
    expect(checkLearningTaskSplit([dev()], { requireBothSplits: false }).problems).toEqual([]);
    expect(checkLearningTaskSplit([dev(), test()], { trainingData: ["", "   "] }).problems).toEqual(
      [],
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  type AutoHumanDiscrepancy,
  autoHumanDiscrepancySchema,
  type BlindGradingRecord,
  blindGradingRecordSchema,
  createBlindExport,
  type GradingDisagreement,
  gradingDisagreementSchema,
  summarizeGrading,
} from "../../src/eval/learning-grading.js";
import { parseLearningTaskDefinition } from "../../src/eval/learning-task.js";

const SHA = "a".repeat(40);

function task(overrides: Record<string, unknown> = {}) {
  return parseLearningTaskDefinition({
    schemaVersion: 1,
    id: "LB-TASK-0001",
    split: "dev",
    repo: { url: "https://example.test/repo.git", initialSha: SHA },
    objective: "Test objective",
    prompt: "Test prompt",
    expected: { result: "Tests pass", tests: ["bun test"] },
    grading: {
      automatic: [{ id: "tests", weight: 1, criteria: "bun test exits 0" }],
      human: [
        { id: "quality", weight: 1, criteria: "clean code" },
        { id: "correctness", weight: 2, criteria: "fixes the bug" },
      ],
    },
    conditions: ["A", "B", "C"],
    ...overrides,
  });
}

describe("blind grading record schema", () => {
  it("accepts a valid blind grading record", () => {
    const record = blindGradingRecordSchema.parse({
      runId: "LB-TASK-0001--abc123def456",
      taskId: "LB-TASK-0001",
      graderId: "grader-1",
      grades: [
        { criterionId: "quality", score: 4, comment: "good" },
        { criterionId: "correctness", score: 5 },
      ],
      gradedAt: "2026-12-20T10:00:00Z",
    });
    expect(record.graderId).toBe("grader-1");
    expect(record.grades).toHaveLength(2);
  });

  it("rejects records with condition or trial exposed", () => {
    expect(() =>
      blindGradingRecordSchema.parse({
        runId: "r1",
        taskId: "LB-TASK-0001",
        condition: "A",
        graderId: "g1",
        grades: [{ criterionId: "quality", score: 3 }],
        gradedAt: "2026-12-20T10:00:00Z",
      }),
    ).toThrow();
    expect(() =>
      blindGradingRecordSchema.parse({
        runId: "r1",
        taskId: "LB-TASK-0001",
        trial: 1,
        graderId: "g1",
        grades: [{ criterionId: "quality", score: 3 }],
        gradedAt: "2026-12-20T10:00:00Z",
      }),
    ).toThrow();
  });

  it("rejects empty grades array", () => {
    expect(() =>
      blindGradingRecordSchema.parse({
        runId: "r1",
        taskId: "LB-TASK-0001",
        graderId: "g1",
        grades: [],
        gradedAt: "2026-12-20T10:00:00Z",
      }),
    ).toThrow();
  });
});

describe("disagreement schema", () => {
  it("accepts a valid disagreement", () => {
    const d = gradingDisagreementSchema.parse({
      runId: "r1",
      criterionId: "quality",
      graders: ["g1", "g2"],
      scores: [3, 5],
      resolution: "consensus",
      finalScore: 4,
      notes: "discussed and agreed",
    });
    expect(d.resolution).toBe("consensus");
    expect(d.finalScore).toBe(4);
  });

  it("allows null finalScore for unresolved", () => {
    const d = gradingDisagreementSchema.parse({
      runId: "r1",
      criterionId: "quality",
      graders: ["g1", "g2"],
      scores: [3, 5],
      resolution: "unresolved",
      finalScore: null,
    });
    expect(d.finalScore).toBeNull();
  });
});

describe("auto-human discrepancy schema", () => {
  it("accepts a valid discrepancy", () => {
    const d = autoHumanDiscrepancySchema.parse({
      runId: "r1",
      taskId: "LB-TASK-0001",
      autoPassed: true,
      humanPassed: false,
      autoCriteria: ["tests"],
      explanation: "tests pass but code quality is poor",
    });
    expect(d.autoPassed).toBe(true);
    expect(d.humanPassed).toBe(false);
  });
});

describe("blind export", () => {
  it("strips condition and trial, produces opaque runId", () => {
    const entries = createBlindExport({
      runs: [
        { taskId: "LB-TASK-0001", condition: "A", trial: 1 },
        { taskId: "LB-TASK-0001", condition: "B", trial: 2 },
      ],
      tasks: [task()],
    });
    expect(entries).toHaveLength(2);
    const first = entries[0];
    const second = entries[1];
    if (!first || !second) throw new Error("expected 2 entries");
    // Run IDs are different even for same task (different condition/trial)
    expect(first.runId).not.toBe(second.runId);
    // Identity hashes are different
    expect(first.runIdentityHash).not.toBe(second.runIdentityHash);
    // Task content is visible
    expect(first.objective).toBe("Test objective");
    expect(first.gradingCriteria).toHaveLength(2);
  });

  it("throws on unknown task id", () => {
    expect(() =>
      createBlindExport({
        runs: [{ taskId: "UNKNOWN", condition: "A", trial: 1 }],
        tasks: [task()],
      }),
    ).toThrow(/unknown task id/);
  });

  it("produces deterministic runIdentityHash", () => {
    const a = createBlindExport({
      runs: [{ taskId: "LB-TASK-0001", condition: "A", trial: 1 }],
      tasks: [task()],
    });
    const b = createBlindExport({
      runs: [{ taskId: "LB-TASK-0001", condition: "A", trial: 1 }],
      tasks: [task()],
    });
    const aFirst = a[0];
    const bFirst = b[0];
    if (!aFirst || !bFirst) throw new Error("expected export entries");
    expect(aFirst.runIdentityHash).toBe(bFirst.runIdentityHash);
  });
});

describe("grading summary", () => {
  it("summarizes records, disagreements, and discrepancies", () => {
    const records: BlindGradingRecord[] = [
      blindGradingRecordSchema.parse({
        runId: "r1",
        taskId: "LB-TASK-0001",
        graderId: "g1",
        grades: [{ criterionId: "quality", score: 4 }],
        gradedAt: "2026-12-20T10:00:00Z",
      }),
      blindGradingRecordSchema.parse({
        runId: "r1",
        taskId: "LB-TASK-0001",
        graderId: "g2",
        grades: [{ criterionId: "quality", score: 2 }],
        gradedAt: "2026-12-20T11:00:00Z",
      }),
    ];
    const disagreements: GradingDisagreement[] = [
      gradingDisagreementSchema.parse({
        runId: "r1",
        criterionId: "quality",
        graders: ["g1", "g2"],
        scores: [4, 2],
        resolution: "consensus",
        finalScore: 3,
      }),
    ];
    const discrepancies: AutoHumanDiscrepancy[] = [
      autoHumanDiscrepancySchema.parse({
        runId: "r1",
        taskId: "LB-TASK-0001",
        autoPassed: true,
        humanPassed: false,
        autoCriteria: ["tests"],
      }),
    ];
    const summary = summarizeGrading({ records, disagreements, discrepancies });
    expect(summary.totalRecords).toBe(2);
    expect(summary.uniqueGraders).toBe(2);
    expect(summary.runsWithDisagreements).toBe(1);
    expect(summary.totalDisagreements).toBe(1);
    expect(summary.resolvedDisagreements).toBe(1);
    expect(summary.autoHumanDiscrepancies).toBe(1);
    expect(summary.autoPassHumanFail).toBe(1);
    expect(summary.autoFailHumanPass).toBe(0);
  });

  it("handles empty inputs", () => {
    const summary = summarizeGrading({ records: [], disagreements: [], discrepancies: [] });
    expect(summary.totalRecords).toBe(0);
    expect(summary.uniqueGraders).toBe(0);
    expect(summary.autoPassHumanFail).toBe(0);
  });
});

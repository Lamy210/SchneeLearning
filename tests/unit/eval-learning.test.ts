import { describe, expect, it } from "vitest";
import {
  aggregateLearning,
  compareConditions,
  conditionsForSuite,
  findEvaluationLeakage,
  holmBonferroni,
  type LearningTaskRun,
  wilsonInterval,
} from "../../src/eval/learning.js";

function run(overrides: Partial<LearningTaskRun> & { taskId: string }): LearningTaskRun {
  return {
    condition: "B",
    trial: 1,
    succeeded: true,
    testsPassed: true,
    ...overrides,
  };
}

describe("learning conditions", () => {
  it("exposes the mini and full condition sets", () => {
    expect(conditionsForSuite("mini")).toEqual(["A", "B", "C"]);
    expect(conditionsForSuite("full")).toHaveLength(8);
  });
});

describe("learning aggregates", () => {
  it("computes success, mislearning and cost per success", () => {
    const runs = [
      run({
        taskId: "t1",
        knowledgeApplied: true,
        mislearned: false,
        tokens: 100,
        costUsd: 0.2,
        knowledgeGenerated: 2,
        knowledgeJudgedInappropriate: 1,
        generalizationApplied: 2,
        generalizationInappropriate: 1,
        skillCandidatesGenerated: 2,
        skillCandidatesAdopted: 1,
        skillApplied: true,
        skillSucceeded: true,
      }),
      run({
        taskId: "t2",
        succeeded: false,
        knowledgeApplied: true,
        mislearned: true,
        tokens: 300,
        costUsd: 0.4,
      }),
      run({ taskId: "t3", condition: "A", succeeded: false }),
    ];
    const aggregate = aggregateLearning(runs, "B");
    expect(aggregate.runs).toBe(2);
    expect(aggregate.successRate).toBe(0.5);
    expect(aggregate.successRateSd).toBeCloseTo(Math.SQRT1_2);
    expect(aggregate.mislearningRate).toBe(0.5);
    expect(aggregate.mislearningRateSd).toBeCloseTo(Math.SQRT1_2);
    expect(aggregate.mislearningWilson[0]).toBeGreaterThan(0);
    expect(aggregate.mislearningWilson[1]).toBeLessThan(1);
    expect(aggregate.passesMislearningThreshold).toBe(false);
    expect(aggregate.meanTokens).toBe(200);
    expect(aggregate.costPerSuccessUsd).toBeCloseTo(0.6);
    expect(aggregate.skillApplicationSuccessRate).toBe(1);
    expect(aggregate.inappropriateKnowledgeRate).toBe(0.5);
    expect(aggregate.inappropriateGeneralizationRate).toBe(0.5);
    expect(aggregate.appropriateSkillGenerationRate).toBe(0.5);
  });

  it("has no rates when there is nothing to measure", () => {
    const aggregate = aggregateLearning([run({ taskId: "t1" })], "B");
    expect(aggregate.skillApplicationSuccessRate).toBeNull();
    expect(aggregate.pointerRecurrenceRate).toBeNull();
    expect(aggregate.errorRecurrenceRate).toBeNull();
    expect(aggregate.skillUpdateImprovementRate).toBeNull();
    expect(aggregate.crossRepoTransferAccuracy).toBeNull();
    expect(aggregate.crossClientSharingEffect).toBeNull();
    expect(aggregate.costPerSuccessUsd).not.toBeNull();
    expect(aggregateLearning([], "C").successRate).toBe(0);
  });

  it("computes recurrence rates (2.1) and skill update improvement (2.4)", () => {
    const runs = [
      run({
        taskId: "t1",
        pointerTotal: 5,
        pointerRecurrences: 1,
        errorFingerprintsTotal: 3,
        errorRecurrences: 0,
        skillsUpdated: 2,
        skillsImprovedAfterUpdate: 1,
      }),
      run({
        taskId: "t2",
        pointerTotal: 3,
        pointerRecurrences: 2,
        errorFingerprintsTotal: 2,
        errorRecurrences: 1,
        skillsUpdated: 1,
        skillsImprovedAfterUpdate: 1,
      }),
    ];
    const aggregate = aggregateLearning(runs, "B");
    // pointerRecurrenceRate = (1+2)/(5+3) = 3/8 = 0.375
    expect(aggregate.pointerRecurrenceRate).toBeCloseTo(0.375);
    // errorRecurrenceRate = (0+1)/(3+2) = 1/5 = 0.2
    expect(aggregate.errorRecurrenceRate).toBeCloseTo(0.2);
    // skillUpdateImprovementRate = (1+1)/(2+1) = 2/3
    expect(aggregate.skillUpdateImprovementRate).toBeCloseTo(2 / 3);
  });

  it("returns null recurrence rates when denominators are zero", () => {
    const runs = [run({ taskId: "t1" })];
    const aggregate = aggregateLearning(runs, "B");
    expect(aggregate.pointerRecurrenceRate).toBeNull();
    expect(aggregate.errorRecurrenceRate).toBeNull();
    expect(aggregate.skillUpdateImprovementRate).toBeNull();
    expect(aggregate.crossRepoTransferAccuracy).toBeNull();
    expect(aggregate.crossClientSharingEffect).toBeNull();
  });

  it("computes cross-repo transfer accuracy and cross-client sharing effect (2.5)", () => {
    const runs = [
      run({
        taskId: "t1",
        crossRepoTransferred: 4,
        crossRepoSucceeded: 3,
        crossClientShared: 5,
        crossClientSucceeded: 4,
      }),
      run({
        taskId: "t2",
        crossRepoTransferred: 2,
        crossRepoSucceeded: 1,
        crossClientShared: 3,
        crossClientSucceeded: 2,
      }),
    ];
    const aggregate = aggregateLearning(runs, "B");
    // crossRepoTransferAccuracy = (3+1)/(4+2) = 4/6 = 2/3
    expect(aggregate.crossRepoTransferAccuracy).toBeCloseTo(2 / 3);
    // crossClientSharingEffect = (4+2)/(5+3) = 6/8 = 0.75
    expect(aggregate.crossClientSharingEffect).toBeCloseTo(0.75);
  });

  it("computes Wilson intervals", () => {
    expect(wilsonInterval(0, 0)).toEqual([0, 1]);
    const none = wilsonInterval(0, 10);
    expect(none[0]).toBe(0);
    expect(none[1]).toBeGreaterThan(0);
    expect(none[1]).toBeLessThan(0.5);
    const all = wilsonInterval(10, 10);
    expect(all[0]).toBeGreaterThan(0.5);
    expect(all[1]).toBe(1);
  });
});

describe("condition comparison", () => {
  function paired(taskCount: number, bSucceeds: (index: number) => boolean): LearningTaskRun[] {
    return Array.from({ length: taskCount }, (_, index) => [
      run({ taskId: `t${index}`, condition: "A", succeeded: false }),
      run({ taskId: `t${index}`, condition: "B", succeeded: bSucceeds(index) }),
    ]).flat();
  }

  it("reports an improvement only when the lower CI bound is above zero", () => {
    const comparison = compareConditions(
      paired(12, () => true),
      "A",
      "B",
    );
    expect(comparison.verdict).toBe("improved");
    expect(comparison.power).toBe("sufficient");
    expect(comparison.ci95[0]).toBeGreaterThan(0);
    expect(comparison.effectSize).toBeNull();
    expect(comparison.sdDifference).toBe(0);
    expect(comparison.mde).toBe(0);
  });

  it("is inconclusive instead of claiming no effect with too few pairs", () => {
    const comparison = compareConditions(
      paired(3, () => true),
      "A",
      "B",
    );
    expect(comparison.power).toBe("insufficient");
    expect(comparison.verdict).toBe("inconclusive");
  });

  it("is inconclusive when the interval crosses zero", () => {
    const mixed = Array.from({ length: 12 }, (_, index) => [
      run({ taskId: `t${index}`, condition: "A", succeeded: index % 2 === 0 }),
      run({ taskId: `t${index}`, condition: "B", succeeded: index % 2 !== 0 }),
    ]).flat();
    const comparison = compareConditions(mixed, "A", "B");
    expect(comparison.meanDifference).toBe(0);
    expect(comparison.sdDifference).toBeGreaterThan(0);
    expect(comparison.mde).toBeGreaterThan(0);
    expect(comparison.ci95[0]).toBeLessThanOrEqual(0);
    expect(comparison.ci95[1]).toBeGreaterThanOrEqual(0);
    expect(comparison.verdict).toBe("inconclusive");
  });

  it("is deterministic", () => {
    const runs = paired(20, (index) => index !== 3);
    expect(compareConditions(runs, "A", "B")).toEqual(compareConditions(runs, "A", "B"));
  });
});

describe("statistics helpers", () => {
  it("adjusts p-values with Holm-Bonferroni in input order", () => {
    const adjusted = holmBonferroni([0.01, 0.04, 0.03]);
    expect(adjusted[0]).toBeCloseTo(0.03);
    expect(adjusted[2]).toBeCloseTo(0.06);
    expect(adjusted[1]).toBeCloseTo(0.06);
    const originals = [0.01, 0.04, 0.03];
    expect(adjusted.every((value, index) => value >= (originals[index] ?? 0))).toBe(true);
  });

  it("detects evaluation text leaking into learning data", () => {
    const leaked = findEvaluationLeakage(
      [
        { id: "eval-1", text: "Fix the failing cache key test in src/cache.ts" },
        { id: "eval-2", text: "short" },
      ],
      [{ id: "learn-1", text: "fix the FAILING cache key test in src/cache.ts please" }],
    );
    expect(leaked).toEqual(["eval-1"]);
  });
});

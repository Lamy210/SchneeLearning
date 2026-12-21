import { describe, expect, it } from "vitest";
import type {
  ConditionComparison,
  LearningAggregate,
  LearningTaskRun,
} from "../../src/eval/learning.js";
import type { LearningExecutionConfig } from "../../src/eval/learning-harness.js";
import {
  buildLearningBenchmarkReport,
  extractFailureCaseStudies,
  learningReportHash,
  renderJsonReport,
  renderMarkdownReport,
} from "../../src/eval/learning-report.js";

function baseConfig(): LearningExecutionConfig {
  return {
    schemaVersion: 1,
    model: {
      evaluationModel: "test-eval",
      generationModel: "test-gen",
      temperature: 0,
    },
    tools: { enabled: ["read", "search"] },
    suite: "mini",
    trials: 3,
    timeoutMs: 30000,
    systemPromptId: "prompt-v1",
    client: "opencode",
    environment: { nodeVersion: "24.11.1" },
  };
}

function sampleAggregate(condition: "A" | "B" | "C"): LearningAggregate {
  return {
    condition,
    runs: 10,
    successes: 7,
    successRate: 0.7,
    successRateSd: 0.48,
    testSuccessRate: 0.8,
    learningAppliedTasks: 5,
    mislearningRate: 0.1,
    mislearningRateSd: 0.32,
    mislearningWilson: [0.02, 0.3],
    skillApplicationSuccessRate: null,
    meanRetries: 2.5,
    meanCorrectionMs: 1500,
    meanTokens: 3000,
    costPerSuccessUsd: 0.05,
    inappropriateKnowledgeRate: null,
    inappropriateGeneralizationRate: null,
    appropriateSkillGenerationRate: null,
    pointerRecurrenceRate: 0.2,
    errorRecurrenceRate: 0.15,
    skillUpdateImprovementRate: null,
    crossRepoTransferAccuracy: null,
    crossClientSharingEffect: null,
    passesMislearningThreshold: true,
  };
}

function sampleComparison(): ConditionComparison {
  return {
    a: "A",
    b: "B",
    metric: "successRate",
    pairs: 10,
    meanDifference: 0.2,
    ci95: [0.05, 0.35],
    sdDifference: 0.25,
    mde: 0.22,
    effectSize: 0.8,
    pValue: 0.01,
    power: "sufficient",
    verdict: "improved",
  };
}

function sampleRuns(): LearningTaskRun[] {
  return [
    {
      taskId: "LB-TASK-0001",
      condition: "A",
      trial: 1,
      succeeded: true,
      testsPassed: true,
    },
    {
      taskId: "LB-TASK-0002",
      condition: "A",
      trial: 1,
      succeeded: false,
      testsPassed: false,
      knowledgeApplied: true,
      mislearned: true,
      retries: 5,
    },
    {
      taskId: "LB-TASK-0003",
      condition: "B",
      trial: 1,
      succeeded: false,
      testsPassed: true,
      skillApplied: true,
      skillSucceeded: false,
    },
  ];
}

describe("extractFailureCaseStudies", () => {
  it("extracts only failed runs", () => {
    const studies = extractFailureCaseStudies(sampleRuns());
    expect(studies).toHaveLength(2);
    const firstStudy = studies[0];
    const secondStudy = studies[1];
    if (!firstStudy || !secondStudy) throw new Error("expected 2 studies");
    expect(firstStudy.taskId).toBe("LB-TASK-0002");
    expect(secondStudy.taskId).toBe("LB-TASK-0003");
  });

  it("identifies mislearning correctly", () => {
    const studies = extractFailureCaseStudies(sampleRuns());
    const mislearned = studies.find((s) => s.taskId === "LB-TASK-0002");
    if (!mislearned) throw new Error("expected mislearned study");
    expect(mislearned.mislearned).toBe(true);
    expect(mislearned.learningContent).toBe("mislearned knowledge applied");
    expect(mislearned.possibleCause).toContain("mislearning");
  });

  it("identifies skill failures", () => {
    const studies = extractFailureCaseStudies(sampleRuns());
    const skillFail = studies.find((s) => s.taskId === "LB-TASK-0003");
    if (!skillFail) throw new Error("expected skill failure study");
    expect(skillFail.application).toBe("skill applied but failed");
  });

  it("returns empty array when all runs succeed", () => {
    const runs: LearningTaskRun[] = [
      { taskId: "t1", condition: "A", trial: 1, succeeded: true, testsPassed: true },
    ];
    expect(extractFailureCaseStudies(runs)).toHaveLength(0);
  });
});

describe("buildLearningBenchmarkReport", () => {
  it("builds a complete report with all sections", () => {
    const report = buildLearningBenchmarkReport({
      config: baseConfig(),
      configHash: "abc123",
      aggregates: [sampleAggregate("A"), sampleAggregate("B")],
      comparisons: [sampleComparison()],
      runs: sampleRuns(),
      generatedAt: "2026-12-20T12:00:00Z",
      environment: { nodeVersion: "24.11.1", platform: "darwin", arch: "arm64" },
    });

    expect(report.schemaVersion).toBe(1);
    expect(report.generatedAt).toBe("2026-12-20T12:00:00Z");
    expect(report.config.suite).toBe("mini");
    expect(report.aggregates).toHaveLength(2);
    expect(report.comparisons).toHaveLength(1);
    expect(report.grading).toBeNull();
    expect(report.failureCaseStudies).toHaveLength(2);
    expect(report.environment.platform).toBe("darwin");
  });

  it("includes grading summary when provided", () => {
    const report = buildLearningBenchmarkReport({
      config: baseConfig(),
      configHash: "abc123",
      aggregates: [sampleAggregate("A")],
      comparisons: [],
      runs: [],
      grading: {
        totalRecords: 5,
        uniqueGraders: 2,
        runsWithDisagreements: 1,
        totalDisagreements: 2,
        resolvedDisagreements: 1,
        autoHumanDiscrepancies: 1,
        autoPassHumanFail: 1,
        autoFailHumanPass: 0,
      },
    });
    expect(report.grading).not.toBeNull();
    if (!report.grading) throw new Error("expected grading summary");
    expect(report.grading.totalRecords).toBe(5);
  });
});

describe("learningReportHash", () => {
  it("produces a stable SHA-256 hash", () => {
    const report = buildLearningBenchmarkReport({
      config: baseConfig(),
      configHash: "abc123",
      aggregates: [],
      comparisons: [],
      runs: [],
      generatedAt: "2026-12-20T12:00:00Z",
    });
    const hash1 = learningReportHash(report);
    const hash2 = learningReportHash(report);
    expect(hash1).toBe(hash2);
    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("renderJsonReport", () => {
  it("produces valid JSON with trailing newline", () => {
    const report = buildLearningBenchmarkReport({
      config: baseConfig(),
      configHash: "abc123",
      aggregates: [sampleAggregate("A")],
      comparisons: [],
      runs: [],
      generatedAt: "2026-12-20T12:00:00Z",
    });
    const json = renderJsonReport(report);
    expect(json.endsWith("\n")).toBe(true);
    const parsed = JSON.parse(json);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.aggregates).toHaveLength(1);
  });
});

describe("renderMarkdownReport", () => {
  it("includes all required sections per LB-107", () => {
    const report = buildLearningBenchmarkReport({
      config: baseConfig(),
      configHash: "abc123def456",
      aggregates: [sampleAggregate("A"), sampleAggregate("B")],
      comparisons: [sampleComparison()],
      runs: sampleRuns(),
      generatedAt: "2026-12-20T12:00:00Z",
      environment: { nodeVersion: "v24.11.1", platform: "darwin", arch: "arm64" },
    });
    const md = renderMarkdownReport(report);

    // Header and metadata
    expect(md).toContain("# LearningBench 評価レポート");
    expect(md).toContain("2026-12-20T12:00:00Z");
    expect(md).toContain("mini");
    expect(md).toContain("`abc123def456`");
    expect(md).toContain("opencode");
    expect(md).toContain("prompt-v1");

    // Aggregate metrics table
    expect(md).toContain("## 条件別指標");
    expect(md).toContain("成功率");
    expect(md).toContain("誤学習率");
    expect(md).toContain("指摘再発率");
    expect(md).toContain("エラー再発率");

    // Comparisons table (LB-108)
    expect(md).toContain("## 条件比較 (LB-108)");
    expect(md).toContain("B vs A");
    expect(md).toContain("改善");
    expect(md).toContain("[0.0500, 0.3500]");

    // Failure case studies (task 4.2)
    expect(md).toContain("## 失敗ケーススタディ (4.2)");
    expect(md).toContain("LB-TASK-0002");
    expect(md).toContain("誤学習検出");
    expect(md).toContain("LB-031");
  });

  it("shows 'なし' when there are no failures", () => {
    const report = buildLearningBenchmarkReport({
      config: baseConfig(),
      configHash: "abc",
      aggregates: [],
      comparisons: [],
      runs: [{ taskId: "t1", condition: "A", trial: 1, succeeded: true, testsPassed: true }],
      generatedAt: "2026-12-20T12:00:00Z",
    });
    const md = renderMarkdownReport(report);
    expect(md).toContain("なし");
  });

  it("includes grading section when grading data is present", () => {
    const report = buildLearningBenchmarkReport({
      config: baseConfig(),
      configHash: "abc",
      aggregates: [],
      comparisons: [],
      runs: [],
      grading: {
        totalRecords: 10,
        uniqueGraders: 3,
        runsWithDisagreements: 2,
        totalDisagreements: 4,
        resolvedDisagreements: 3,
        autoHumanDiscrepancies: 1,
        autoPassHumanFail: 1,
        autoFailHumanPass: 0,
      },
      generatedAt: "2026-12-20T12:00:00Z",
    });
    const md = renderMarkdownReport(report);
    expect(md).toContain("## 人手採点サマリ (LB-104)");
    expect(md).toContain("採点レコード数: 10");
    expect(md).toContain("採点者数: 3");
    expect(md).toContain("自動合格/人手不合格: 1");
  });

  it("renders inconclusive verdict correctly", () => {
    const comparison: ConditionComparison = {
      ...sampleComparison(),
      verdict: "inconclusive",
      power: "insufficient",
    };
    const report = buildLearningBenchmarkReport({
      config: baseConfig(),
      configHash: "abc",
      aggregates: [],
      comparisons: [comparison],
      runs: [],
      generatedAt: "2026-12-20T12:00:00Z",
    });
    const md = renderMarkdownReport(report);
    expect(md).toContain("判定不能");
    expect(md).toContain("不足");
  });
});

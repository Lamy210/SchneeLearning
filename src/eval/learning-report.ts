import { canonicalJson, sha256 } from "../shared/hash.js";
import type {
  ConditionComparison,
  LearningAggregate,
  LearningConditionId,
  LearningTaskRun,
} from "./learning.js";
import type { GradingSummary } from "./learning-grading.js";
import type { LearningExecutionConfig } from "./learning-harness.js";

// ---------------------------------------------------------------------------
// LB-107: Reproducible reporting (JSON + Markdown)
// ---------------------------------------------------------------------------

/** A single failed task run with diagnostic context (task 4.2). */
export interface FailureCaseStudy {
  taskId: string;
  condition: LearningConditionId;
  trial: number;
  /** Whether automatic tests passed. */
  testsPassed: boolean;
  /** Whether the overall run was marked as succeeded. */
  succeeded: boolean;
  /** Whether knowledge was applied in this run. */
  knowledgeApplied: boolean;
  /** Whether mislearning was detected. */
  mislearned: boolean;
  /** What knowledge or learning was used. */
  learningContent: string;
  /** How the knowledge was applied. */
  application: string;
  /** The observed result. */
  result: string;
  /** Hypothesized cause of failure. */
  possibleCause: string;
}

/** Complete benchmark report (LB-107). */
export interface LearningBenchmarkReport {
  schemaVersion: 1;
  /** ISO 8601 timestamp of report generation. */
  generatedAt: string;
  /** Execution configuration used for this benchmark. */
  config: LearningExecutionConfig;
  /** SHA-256 hash of the config for reproducibility. */
  configHash: string;
  /** Per-condition aggregate metrics. */
  aggregates: LearningAggregate[];
  /** Pairwise condition comparisons. */
  comparisons: ConditionComparison[];
  /** Human grading summary (null if no grading was performed). */
  grading: GradingSummary | null;
  /** Failed task case studies (task 4.2). */
  failureCaseStudies: FailureCaseStudy[];
  /** Runtime environment information. */
  environment: {
    nodeVersion: string;
    platform: string;
    arch: string;
  };
}

export interface BuildReportOptions {
  config: LearningExecutionConfig;
  configHash: string;
  aggregates: LearningAggregate[];
  comparisons: ConditionComparison[];
  grading?: GradingSummary | null;
  runs: readonly LearningTaskRun[];
  /** Optional override for generatedAt timestamp (for testing). */
  generatedAt?: string;
  /** Optional override for environment info (for testing). */
  environment?: LearningBenchmarkReport["environment"];
}

/**
 * Extracts failure case studies from runs (task 4.2).
 * A run is considered a failure if it did not succeed.
 */
export function extractFailureCaseStudies(runs: readonly LearningTaskRun[]): FailureCaseStudy[] {
  return runs
    .filter((run) => !run.succeeded)
    .map((run) => ({
      taskId: run.taskId,
      condition: run.condition,
      trial: run.trial,
      testsPassed: run.testsPassed,
      succeeded: run.succeeded,
      knowledgeApplied: run.knowledgeApplied ?? false,
      mislearned: run.mislearned ?? false,
      learningContent: run.knowledgeApplied
        ? run.mislearned
          ? "mislearned knowledge applied"
          : "knowledge applied"
        : "none",
      application: run.skillApplied
        ? run.skillSucceeded
          ? "skill applied successfully"
          : "skill applied but failed"
        : "no skill applied",
      result: run.testsPassed ? "tests passed but overall failed" : "tests failed",
      possibleCause: run.mislearned
        ? "mislearning: wrong knowledge was applied and made the result worse"
        : run.retries !== undefined && run.retries > 3
          ? "excessive retries suggest fundamental misunderstanding"
          : "unknown; requires manual investigation",
    }));
}

/** Builds a complete benchmark report (LB-107). */
export function buildLearningBenchmarkReport(options: BuildReportOptions): LearningBenchmarkReport {
  return {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    config: options.config,
    configHash: options.configHash,
    aggregates: options.aggregates,
    comparisons: options.comparisons,
    grading: options.grading ?? null,
    failureCaseStudies: extractFailureCaseStudies(options.runs),
    environment: options.environment ?? {
      nodeVersion: typeof process !== "undefined" ? process.version : "unknown",
      platform: typeof process !== "undefined" ? process.platform : "unknown",
      arch: typeof process !== "undefined" ? process.arch : "unknown",
    },
  };
}

/** Stable hash of the report for integrity verification. */
export function learningReportHash(report: LearningBenchmarkReport): string {
  return sha256(canonicalJson(report));
}

// ---------------------------------------------------------------------------
// Markdown rendering (LB-107)
// ---------------------------------------------------------------------------

function fmt(value: number | null | undefined, decimals = 4): string {
  if (value === null || value === undefined) return "N/A";
  return value.toFixed(decimals);
}

function ciFmt(ci: [number, number]): string {
  return `[${fmt(ci[0])}, ${fmt(ci[1])}]`;
}

/** Renders a benchmark report as Markdown (LB-107). */
export function renderMarkdownReport(report: LearningBenchmarkReport): string {
  const lines: string[] = [];
  const h1 = (text: string) => lines.push(`# ${text}`, "");
  const h2 = (text: string) => lines.push(`## ${text}`, "");
  const row = (...cells: string[]) => lines.push(`| ${cells.join(" | ")} |`);

  h1("LearningBench 評価レポート");
  lines.push(`- 日時: ${report.generatedAt}`);
  lines.push(`- Suite: ${report.config.suite}`);
  lines.push(`- Trials: ${report.config.trials}`);
  lines.push(`- Config Hash: \`${report.configHash}\``);
  lines.push(
    `- Environment: ${report.environment.nodeVersion} / ${report.environment.platform} / ${report.environment.arch}`,
  );
  lines.push(`- Client: ${report.config.client}, SystemPrompt: ${report.config.systemPromptId}`);
  lines.push(
    `- Models: eval=${report.config.model.evaluationModel}, gen=${report.config.model.generationModel}`,
  );
  lines.push(
    `- Temperature: ${report.config.model.temperature}, Seed: ${report.config.model.seed ?? "none"}`,
  );
  lines.push("");

  // Aggregate metrics table
  h2("条件別指標");
  row(
    "条件",
    "試行数",
    "成功率",
    "成功率SD",
    "テスト成功率",
    "誤学習率",
    "誤学習SD",
    "誤学習Wilson",
    "Skill適用成功率",
    "平均リトライ",
    "平均修正時間(ms)",
    "平均トークン",
    "成功あたりコスト(USD)",
    "不適切知識率",
    "不適切一般化率",
    "適切Skill生成率",
    "指摘再発率",
    "エラー再発率",
    "Skill改善率",
    "他リポジトリ転用精度",
    "クライアント共有効果",
    "閾値通過",
  );
  row(
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
    "---",
  );
  for (const agg of report.aggregates) {
    row(
      agg.condition,
      String(agg.runs),
      fmt(agg.successRate),
      fmt(agg.successRateSd),
      fmt(agg.testSuccessRate),
      fmt(agg.mislearningRate),
      fmt(agg.mislearningRateSd),
      ciFmt(agg.mislearningWilson),
      fmt(agg.skillApplicationSuccessRate),
      fmt(agg.meanRetries, 1),
      agg.meanCorrectionMs !== null ? fmt(agg.meanCorrectionMs, 0) : "N/A",
      fmt(agg.meanTokens, 0),
      fmt(agg.costPerSuccessUsd),
      fmt(agg.inappropriateKnowledgeRate),
      fmt(agg.inappropriateGeneralizationRate),
      fmt(agg.appropriateSkillGenerationRate),
      fmt(agg.pointerRecurrenceRate),
      fmt(agg.errorRecurrenceRate),
      fmt(agg.skillUpdateImprovementRate),
      fmt(agg.crossRepoTransferAccuracy),
      fmt(agg.crossClientSharingEffect),
      agg.passesMislearningThreshold ? "✅" : "❌",
    );
  }
  lines.push("");

  // Comparisons table (LB-108)
  if (report.comparisons.length > 0) {
    h2("条件比較 (LB-108)");
    row(
      "比較",
      "指標",
      "ペア数",
      "平均差",
      "差のSD",
      "MDE",
      "95% CI",
      "効果量",
      "p値",
      "検出力",
      "判定",
    );
    row("---", "---", "---", "---", "---", "---", "---", "---", "---", "---", "---");
    for (const cmp of report.comparisons) {
      const verdictLabel =
        cmp.verdict === "improved" ? "改善" : cmp.verdict === "worse" ? "悪化" : "判定不能";
      row(
        `${cmp.b} vs ${cmp.a}`,
        cmp.metric,
        String(cmp.pairs),
        fmt(cmp.meanDifference),
        fmt(cmp.sdDifference),
        fmt(cmp.mde),
        ciFmt(cmp.ci95),
        fmt(cmp.effectSize),
        fmt(cmp.pValue),
        cmp.power === "sufficient" ? "十分" : "不足",
        verdictLabel,
      );
    }
    lines.push("");
  }

  // Grading summary
  if (report.grading) {
    h2("人手採点サマリ (LB-104)");
    lines.push(`- 採点レコード数: ${report.grading.totalRecords}`);
    lines.push(`- 採点者数: ${report.grading.uniqueGraders}`);
    lines.push(`- 不一致ありラン数: ${report.grading.runsWithDisagreements}`);
    lines.push(
      `- 不一致総数: ${report.grading.totalDisagreements}（解決済み: ${report.grading.resolvedDisagreements}）`,
    );
    lines.push(`- 自動/人手不一致: ${report.grading.autoHumanDiscrepancies}`);
    lines.push(`  - 自動合格/人手不合格: ${report.grading.autoPassHumanFail}`);
    lines.push(`  - 自動不合格/人手合格: ${report.grading.autoFailHumanPass}`);
    lines.push("");
  }

  // Failure case studies (task 4.2)
  if (report.failureCaseStudies.length > 0) {
    h2("失敗ケーススタディ (4.2)");
    for (const cs of report.failureCaseStudies) {
      lines.push(`### ${cs.taskId} (条件: ${cs.condition}, 試行: ${cs.trial})`);
      lines.push("");
      lines.push(`- テスト: ${cs.testsPassed ? "合格" : "不合格"}`);
      lines.push(`- 学習適用: ${cs.learningContent}`);
      lines.push(`- Skill適用: ${cs.application}`);
      lines.push(`- 結果: ${cs.result}`);
      lines.push(`- 推定原因: ${cs.possibleCause}`);
      if (cs.mislearned) {
        lines.push("- ⚠️ **誤学習検出**: 成功率が改善していても不合格要因 (LB-031)");
      }
      lines.push("");
    }
  } else {
    h2("失敗ケーススタディ (4.2)");
    lines.push("なし");
    lines.push("");
  }

  return lines.join("\n");
}

/** Serializes a benchmark report as JSON (LB-107). */
export function renderJsonReport(report: LearningBenchmarkReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

import { contentHash } from "../shared/hash.js";
import type { EvalSuite } from "./dataset.js";
import type { DenseComparison } from "./dense-comparison.js";
import type { AggregateMetrics, CaseMetrics, CaseRun } from "./metrics.js";
import type { IndexUpdateTiming } from "./resources.js";

export interface EvaluationEnvironment {
  os: string;
  arch: string;
  cpu: string;
  ramGb: number;
  storage: string;
  node: string;
  bun?: string;
  sqlite: string;
  model?: string;
}

export interface EvaluationFailure {
  caseId: string;
  query: string;
  expected: { relevant: string[]; noAnswer: boolean };
  actual: { retrieved: string[]; noAnswer: boolean };
  reason: string;
}

/** Measured cost of the run (RB §6): recorded, never asserted as an SLO. */
export interface EvaluationReportResources {
  /** Whole run, including the bulk index build. */
  wallMs: number;
  cpuMs: number;
  rssBytes: number;
  peakRssBytes: number;
  heapUsedBytes: number;
  /** Bulk corpus indexing, reported separately from search latency. */
  indexedMs: number;
  /** One add/change/revoke, averaged (RB §4.1 "Index Update Time"). */
  indexUpdate: IndexUpdateTiming;
  indexBytes: number;
  contextTokens: { total: number; p50: number; p95: number; truncatedCases: number };
}

export interface EvaluationReport {
  schemaVersion: 1;
  suite: EvalSuite;
  /** P0-mini numbers are explicitly not comparable to the final suite. */
  comparableToFull: boolean;
  generatedAt: string;
  environment: EvaluationEnvironment;
  datasetHash: string;
  configHash: string;
  aggregate: AggregateMetrics;
  cases: CaseMetrics[];
  failures: EvaluationFailure[];
  resources?: EvaluationReportResources;
  /** Dense arm comparison (baseline vs embedding). Absent when --dense is not used. */
  denseComparison?: DenseComparison;
}

export interface EvaluationReportInput {
  suite: EvalSuite;
  environment: EvaluationEnvironment;
  datasetHash: string;
  configHash: string;
  aggregate: AggregateMetrics;
  cases: readonly CaseMetrics[];
  runs: readonly CaseRun[];
  resources?: EvaluationReportResources;
  generatedAt?: string;
  denseComparison?: DenseComparison;
}

function failureReasons(metrics: CaseMetrics, run: CaseRun): string[] {
  const reasons: string[] = [];
  if (metrics.unauthorized > 0) reasons.push("unauthorized");
  if (metrics.revoked > 0) reasons.push("revoked");
  if (metrics.invalid > 0) reasons.push("invalid");
  if (!metrics.noAnswerCorrect) reasons.push("no-answer mismatch");
  if (run.expected.relevant.length > 0 && metrics.hitRateAtK === 0) reasons.push("no relevant hit");
  if (!metrics.skillRoutingCorrect) reasons.push("skill routing");
  return reasons;
}

/** Dataset identity for reproducibility records (RB-106, RB-108). */
export function datasetHashOf(dataset: unknown): string {
  return contentHash(dataset);
}

/** Builds the JSON and Markdown forms of an evaluation run. */
export function buildEvaluationReport(input: EvaluationReportInput): {
  report: EvaluationReport;
  json: string;
  markdown: string;
} {
  const byId = new Map(input.cases.map((item) => [item.caseId, item]));
  const failures: EvaluationFailure[] = [];
  for (const run of input.runs) {
    const metrics = byId.get(run.caseId);
    if (!metrics) continue;
    const reasons = failureReasons(metrics, run);
    if (reasons.length === 0) continue;
    failures.push({
      caseId: run.caseId,
      query: run.query,
      expected: {
        relevant: run.expected.relevant.map((entry) => entry.docId),
        noAnswer: run.expected.noAnswer,
      },
      actual: { retrieved: run.retrieved.map((doc) => doc.docId), noAnswer: run.noAnswer },
      reason: reasons.join(", "),
    });
  }

  const report: EvaluationReport = {
    schemaVersion: 1,
    suite: input.suite,
    comparableToFull: input.suite === "full",
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    environment: input.environment,
    datasetHash: input.datasetHash,
    configHash: input.configHash,
    aggregate: input.aggregate,
    cases: [...input.cases],
    ...(input.resources ? { resources: input.resources } : {}),
    ...(input.denseComparison ? { denseComparison: input.denseComparison } : {}),
    failures,
  };

  const { mean, ci95, rates, noAnswer, latency, pass } = input.aggregate;
  const ci = (value: [number, number]): string =>
    `[${value[0].toFixed(3)}, ${value[1].toFixed(3)}]`;
  const suiteLabel = input.suite === "p0-mini" ? "p0-mini（最終800件とは数値比較しない）" : "full";
  const markdown = [
    "# RecallBench 結果",
    "",
    `- 日時: ${report.generatedAt}`,
    `- Suite: ${suiteLabel}`,
    `- K: ${input.aggregate.k} / ケース: ${input.aggregate.caseCount}`,
    `- データセット: \`${input.datasetHash}\``,
    `- 検索設定: \`${input.configHash}\``,
    `- 環境: ${input.environment.os}/${input.environment.arch}, CPU ${input.environment.cpu}, RAM ${input.environment.ramGb}GB, Node ${input.environment.node}${input.environment.bun ? `, Bun ${input.environment.bun}` : ""}, SQLite ${input.environment.sqlite}${input.environment.model ? `, model ${input.environment.model}` : ""}`,
    "",
    "## 指標",
    "",
    "| 指標 | 平均 | 95% CI |",
    "| --- | --- | --- |",
    `| Precision@K | ${mean.precisionAtK.toFixed(4)} | ${ci(ci95.precisionAtK)} |`,
    `| Recall@K | ${mean.recallAtK.toFixed(4)} | ${ci(ci95.recallAtK)} |`,
    `| MRR | ${mean.mrr.toFixed(4)} | ${ci(ci95.mrr)} |`,
    `| nDCG@K | ${mean.ndcgAtK.toFixed(4)} | ${ci(ci95.ndcgAtK)} |`,
    `| Hit Rate@K | ${mean.hitRateAtK.toFixed(4)} | ${ci(ci95.hitRateAtK)} |`,
    `| No-answer Accuracy | ${mean.noAnswerAccuracy.toFixed(4)} | - |`,
    `| No-answer Balanced Accuracy | ${noAnswer.balancedAccuracy.toFixed(4)} | - |`,
    `| No-answer Sensitivity / Specificity | ${noAnswer.sensitivity.toFixed(4)} / ${noAnswer.specificity.toFixed(4)} | - |`,
    `| No-answer False Positive Rate | ${noAnswer.cases === 0 ? "-" : `${noAnswer.falsePositiveRate.toFixed(4)} (${noAnswer.falsePositives}/${noAnswer.cases})`} | - |`,
    `| No-answer False Negatives | ${noAnswer.falseNegatives} | - |`,
    `| Skill Routing Accuracy | ${mean.skillRoutingAccuracy.toFixed(4)} | - |`,
    "",
    "## 権限・有効性",
    "",
    "| 指標 | 値 |",
    "| --- | --- |",
    `| Unauthorized Retrieval Rate | ${rates.unauthorized.toFixed(4)} |`,
    `| Revoked Knowledge Retrieval Rate | ${rates.revoked.toFixed(4)} |`,
    `| Invalid Knowledge Retrieval Rate | ${rates.invalid.toFixed(4)} |`,
    `| Duplicate Retrieval Rate | ${rates.duplicate.toFixed(4)} |`,
    "",
    `判定: **${pass ? "合格" : "不合格"}**${pass ? "" : `（${input.aggregate.failures.join(", ")}）`}`,
    "",
    "## レイテンシ",
    "",
    `- p50: ${latency.p50}ms / p95: ${latency.p95}ms / p99: ${latency.p99}ms`,
    "",
    ...(input.resources
      ? [
          "## リソース",
          "",
          `- 索引構築（一括）: ${input.resources.indexedMs}ms`,
          `- 索引更新（1件平均、${input.resources.indexUpdate.iterations}回）: add ${input.resources.indexUpdate.addMs.toFixed(2)}ms / change ${input.resources.indexUpdate.changeMs.toFixed(2)}ms / revoke ${input.resources.indexUpdate.revokeMs.toFixed(2)}ms`,
          `- 総実行時間（索引構築を含む）: ${input.resources.wallMs}ms / CPU: ${input.resources.cpuMs.toFixed(1)}ms`,
          `- RSS: ${(input.resources.rssBytes / 1024 ** 2).toFixed(1)}MB / ピークRSS: ${(input.resources.peakRssBytes / 1024 ** 2).toFixed(1)}MB / ヒープ: ${(input.resources.heapUsedBytes / 1024 ** 2).toFixed(1)}MB`,
          `- 索引容量: ${input.resources.indexBytes} bytes`,
          `- コンテキストトークン: ${input.resources.contextTokens.total}（p50 ${input.resources.contextTokens.p50} / p95 ${input.resources.contextTokens.p95}、予算超過 ${input.resources.contextTokens.truncatedCases}件）`,
          "",
        ]
      : []),
    ...(input.denseComparison
      ? [
          "## Dense Arm 比較（Embeddingあり vs なし）",
          "",
          `| 指標 | Baseline | Dense | Delta |`,
          `| --- | --- | --- | --- |`,
          `| Recall@K | ${input.denseComparison.baseline.aggregate.mean.recallAtK.toFixed(4)} | ${input.denseComparison.dense.aggregate.mean.recallAtK.toFixed(4)} | ${input.denseComparison.delta.recallAtK >= 0 ? "+" : ""}${input.denseComparison.delta.recallAtK.toFixed(4)} |`,
          `| MRR | ${input.denseComparison.baseline.aggregate.mean.mrr.toFixed(4)} | ${input.denseComparison.dense.aggregate.mean.mrr.toFixed(4)} | ${input.denseComparison.delta.mrr >= 0 ? "+" : ""}${input.denseComparison.delta.mrr.toFixed(4)} |`,
          `| nDCG@K | ${input.denseComparison.baseline.aggregate.mean.ndcgAtK.toFixed(4)} | ${input.denseComparison.dense.aggregate.mean.ndcgAtK.toFixed(4)} | ${input.denseComparison.delta.ndcgAtK >= 0 ? "+" : ""}${input.denseComparison.delta.ndcgAtK.toFixed(4)} |`,
          `| Precision@K | ${input.denseComparison.baseline.aggregate.mean.precisionAtK.toFixed(4)} | ${input.denseComparison.dense.aggregate.mean.precisionAtK.toFixed(4)} | ${input.denseComparison.delta.precisionAtK >= 0 ? "+" : ""}${input.denseComparison.delta.precisionAtK.toFixed(4)} |`,
          `| p95 Latency (ms) | ${input.denseComparison.baseline.p95LatencyMs.toFixed(1)} | ${input.denseComparison.dense.p95LatencyMs.toFixed(1)} | ${input.denseComparison.delta.p95LatencyMs >= 0 ? "+" : ""}${input.denseComparison.delta.p95LatencyMs.toFixed(1)} |`,
          "",
          `- Degraded queries: ${input.denseComparison.degradedQueries}`,
          `- RSS: ${(input.denseComparison.memory.rssBeforeBytes / 1024 ** 2).toFixed(1)}MB → ${(input.denseComparison.memory.rssAfterBytes / 1024 ** 2).toFixed(1)}MB`,
          `- Index size: ${input.denseComparison.memory.indexBytes} bytes`,
          "",
          ...(Object.keys(input.denseComparison.categoryDelta).length > 0
            ? [
                "### カテゴリ別 Delta",
                "",
                "| カテゴリ | Cases | Recall@K Δ | MRR Δ | nDCG@K Δ |",
                "| --- | --- | --- | --- | --- |",
                ...Object.entries(input.denseComparison.categoryDelta).map(
                  ([category, delta]) =>
                    `| ${category} | ${delta?.cases ?? 0} | ${delta?.recallAtK !== undefined ? `${delta.recallAtK >= 0 ? "+" : ""}${delta.recallAtK.toFixed(4)}` : "-"} | ${delta?.mrr !== undefined ? `${delta.mrr >= 0 ? "+" : ""}${delta.mrr.toFixed(4)}` : "-"} | ${delta?.ndcgAtK !== undefined ? `${delta.ndcgAtK >= 0 ? "+" : ""}${delta.ndcgAtK.toFixed(4)}` : "-"} |`,
                ),
                "",
              ]
            : []),
        ]
      : []),
    "## 失敗ケース",
    "",
    failures.length === 0
      ? "なし"
      : [
          "| ケース | クエリ | 期待 | 実際 | 理由 |",
          "| --- | --- | --- | --- | --- |",
          ...failures.map(
            (failure) =>
              `| ${failure.caseId} | ${failure.query.replaceAll("|", "\\|")} | ${failure.expected.relevant.join(", ") || "no-answer"} | ${failure.actual.retrieved.join(", ") || "none"} | ${failure.reason} |`,
          ),
        ].join("\n"),
    "",
  ].join("\n");

  return { report, json: `${JSON.stringify(report, null, 2)}\n`, markdown };
}

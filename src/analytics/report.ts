import type { AnalyticsMetrics } from "./aggregate.js";

export interface AnalyticsReportInput {
  metrics: AnalyticsMetrics;
  generatedAt?: string;
  environment?: Record<string, string>;
}

export interface AnalyticsReport {
  json: string;
  markdown: string;
}

function table(rows: Record<string, number>): string {
  const keys = Object.keys(rows).sort();
  if (keys.length === 0) return "- なし";
  return keys.map((key) => `- ${key}: ${rows[key]}`).join("\n");
}

/**
 * Exports aggregates as JSON and Markdown (AN-005). Only counts and metadata
 * are included; no raw session content, prompt text or secrets (AN-003).
 */
export function buildAnalyticsReport(input: AnalyticsReportInput): AnalyticsReport {
  const { metrics } = input;
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const payload = {
    schemaVersion: 1,
    generatedAt,
    period: metrics.period,
    scopeKey: metrics.scopeKey,
    ...(input.environment !== undefined ? { environment: input.environment } : {}),
    metrics,
  };

  const markdown = [
    "# SchneeLearning 分析レポート",
    "",
    `- 期間: ${metrics.period.from} 〜 ${metrics.period.to}`,
    `- スコープ: ${metrics.scopeKey}`,
    `- 生成日時: ${generatedAt}`,
    "",
    "## 学習イベント",
    "",
    `- 合計: ${metrics.events.total}`,
    table(metrics.events.byType),
    "",
    "## ジョブ",
    "",
    `- 合計: ${metrics.jobs.total}`,
    table(metrics.jobs.byState),
    "",
    "## 候補",
    "",
    `- 合計: ${metrics.candidates.total}`,
    table(metrics.candidates.byStatus),
    "",
    "### リスク分布",
    "",
    table(metrics.candidates.byRisk),
    "",
    "## 検索",
    "",
    `- 実行: ${metrics.search.runs}`,
    `- ヒット: ${metrics.search.hitRuns}`,
    `- 空振り: ${metrics.search.emptyRuns}`,
    `- ヒット率: ${(metrics.search.hitRate * 100).toFixed(1)}%`,
    `- トークン: ${metrics.search.tokens}`,
    `- コスト (USD): ${metrics.search.costUsd.toFixed(4)}`,
    "",
    "## 再発",
    "",
    `- 合計: ${metrics.recurrence.total}`,
    table(metrics.recurrence.byFingerprint),
    "",
    "## 誤学習サンプル",
    "",
    `- 件数: ${metrics.mislearned}`,
    "",
    "## Skill 利用",
    "",
    metrics.skills.length === 0
      ? "- なし"
      : metrics.skills
          .map(
            (skill) =>
              `- ${skill.skillId}: ${skill.uses} 回、成功 ${skill.successes}、成功率 ${(skill.successRate * 100).toFixed(1)}%`,
          )
          .join("\n"),
    "",
  ].join("\n");

  return { json: `${JSON.stringify(payload, null, 2)}\n`, markdown };
}

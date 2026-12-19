import type { AnalyticsMetrics } from "./aggregate.js";
import { type AnalyticsReportPayload, analyticsReportSchema } from "./schema.js";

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

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** The schema requires UTC ISO timestamps; aggregation accepts any parseable one. */
function toIso(value: string, label: string): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`invalid ${label}: ${value}`);
  return new Date(ms).toISOString();
}

/** Approved (merged counts as approved) over decided candidates. */
function approvalRate(metrics: AnalyticsMetrics): number {
  const approved =
    (metrics.candidates.byStatus.approved ?? 0) + (metrics.candidates.byStatus.merged ?? 0);
  const rejected = metrics.candidates.byStatus.rejected ?? 0;
  return approved + rejected === 0 ? 0 : approved / (approved + rejected);
}

/** Quality of what was learned, derived only from aggregates (AN-003). */
function qualityAnalysis(metrics: AnalyticsMetrics): string[] {
  const totalUses = metrics.skills.reduce((sum, skill) => sum + skill.uses, 0);
  const totalSuccesses = metrics.skills.reduce((sum, skill) => sum + skill.successes, 0);
  const overall = totalUses === 0 ? 0 : totalSuccesses / totalUses;
  const weak = metrics.skills.filter((skill) => skill.uses > 0 && skill.successRate < 0.5);
  // Mislearned samples are their own population, so this is a ratio against
  // candidates, not a subset rate; it is labelled as such.
  const mislearnedRatio = metrics.mislearned / Math.max(1, metrics.candidates.total);
  return [
    `- 検索ヒット率: ${percent(metrics.search.hitRate)}（${metrics.search.hitRuns}/${metrics.search.runs}）`,
    `- Skill 成功率（全体）: ${percent(overall)}（${totalSuccesses}/${totalUses}）`,
    `- 成功率 50% 未満の Skill: ${weak.length === 0 ? "なし" : weak.map((skill) => skill.skillId).join(", ")}`,
    `- 誤学習比率（誤学習/候補）: ${percent(mislearnedRatio)}（${metrics.mislearned}/${metrics.candidates.total}）`,
  ];
}

/**
 * Exports aggregates as JSON and Markdown (AN-005). Only counts and metadata
 * are included; no raw session content, prompt text or secrets (AN-003). The
 * JSON document is validated against the published schema before it leaves.
 */
export function buildAnalyticsReport(input: AnalyticsReportInput): AnalyticsReport {
  const generatedAt = toIso(input.generatedAt ?? new Date().toISOString(), "generatedAt");
  const period = {
    from: toIso(input.metrics.period.from, "period.from"),
    to: toIso(input.metrics.period.to, "period.to"),
  };
  const metrics: AnalyticsMetrics = { ...input.metrics, period };
  const payload: AnalyticsReportPayload = {
    schemaVersion: 1,
    generatedAt,
    period,
    scopeKey: metrics.scopeKey,
    ...(input.environment !== undefined ? { environment: input.environment } : {}),
    metrics,
  };
  // Fail closed: an aggregate that drifts from the schema is never exported.
  const validated = analyticsReportSchema.parse(payload);

  const markdown = [
    "# SchneeLearning 分析レポート",
    "",
    `- 期間: ${period.from} 〜 ${period.to}`,
    `- スコープ: ${metrics.scopeKey}`,
    `- 生成日時: ${generatedAt}`,
    "",
    "## 学習分析",
    "",
    `- 候補合計: ${metrics.candidates.total}`,
    `- 承認率（承認 / 承認+却下）: ${percent(approvalRate(metrics))}`,
    `- 再発合計: ${metrics.recurrence.total}`,
    `- 誤学習サンプル: ${metrics.mislearned}`,
    "",
    "### リスク分布",
    "",
    table(metrics.candidates.byRisk),
    "",
    "## 品質学習分析",
    "",
    ...qualityAnalysis(metrics),
    "",
    "### Skill 別",
    "",
    metrics.skills.length === 0
      ? "- なし"
      : metrics.skills
          .map(
            (skill) =>
              `- ${skill.skillId}: ${skill.uses} 回、成功 ${skill.successes}、成功率 ${percent(skill.successRate)}`,
          )
          .join("\n"),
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
    "## 検索",
    "",
    `- 実行: ${metrics.search.runs}`,
    `- ヒット: ${metrics.search.hitRuns}`,
    `- 空振り: ${metrics.search.emptyRuns}`,
    `- ヒット率: ${percent(metrics.search.hitRate)}`,
    `- トークン: ${metrics.search.tokens}`,
    `- コスト (USD): ${metrics.search.costUsd.toFixed(4)}`,
    "",
    "## 再発",
    "",
    `- 合計: ${metrics.recurrence.total}`,
    table(metrics.recurrence.byFingerprint),
    "",
    "## 文書",
    "",
    `- 合計: ${metrics.documents.total}`,
    table(metrics.documents.byStatus),
    "",
  ].join("\n");

  return { json: `${JSON.stringify(validated, null, 2)}\n`, markdown };
}

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AnalyticsDomainInput,
  type AnalyticsMetrics,
  aggregateAnalytics,
  type CandidateSample,
} from "../../analytics/aggregate.js";
import { buildAnalyticsReport } from "../../analytics/report.js";
import { type AnalyticsServer, startAnalyticsServer } from "../../analytics/server.js";
import { listKnowledgeRecordPaths, readKnowledgeRecord } from "../../memory/git/knowledge.js";
import { migrate, openDatabase } from "../../memory/local/db.js";
import { loadConfig, scopeKeyOf } from "../../shared/config.js";
import { repositoryScopeKey } from "../../shared/scope.js";

export interface AnalyticsCommandOptions {
  cwd: string;
  /** Inclusive ISO timestamp; defaults to 30 days before `to`. */
  from?: string;
  to?: string;
  scopeKey?: string;
  outDir?: string;
  now?: string;
}

/** Knowledge status → learning-candidate status, for aggregation only. */
const CANDIDATE_STATUS: Readonly<Record<string, CandidateSample["status"]>> = {
  proposed: "proposed",
  active: "approved",
  superseded: "merged",
  deprecated: "merged",
  quarantined: "held",
  revoked: "rejected",
  expired: "rejected",
};

/**
 * Git knowledge as candidate samples: identifiers, status, risk, scope and
 * timestamps only. Titles, statements and text never enter analytics (AN-003).
 */
function knowledgeDomain(cwd: string): AnalyticsDomainInput {
  const candidates: CandidateSample[] = [];
  for (const path of listKnowledgeRecordPaths(cwd)) {
    try {
      const record = readKnowledgeRecord(path);
      candidates.push({
        id: record.id,
        kind: record.kind,
        status: CANDIDATE_STATUS[record.status] ?? "held",
        risk: record.risk,
        scopeKey: scopeKeyOf(record.scope),
        createdAt: record.createdAt,
      });
    } catch {
      // Malformed records are reported by `schnee sync`, not here.
    }
  }
  return { candidates };
}

export interface AnalyticsReportResult {
  metrics: AnalyticsMetrics;
  markdown: string;
  json: string;
  reportPath?: string;
  markdownPath?: string;
}

function resolveScopeKey(cwd: string, scopeKey?: string): string {
  if (scopeKey) return scopeKey;
  const repo = repositoryScopeKey(loadConfig(cwd));
  if (!repo) throw new Error("scopeKey required or set organizationId/repositoryId in config");
  return repo;
}

/** Aggregates the local database and Git metadata into a printable report (AN-001/005). */
export function runAnalyticsReport(options: AnalyticsCommandOptions): AnalyticsReportResult {
  const cwd = options.cwd;
  const scopeKey = resolveScopeKey(cwd, options.scopeKey);
  const databasePath = join(cwd, ".schnee", "local", "schnee.db");
  if (!existsSync(databasePath)) {
    throw new Error(`database not found: ${databasePath} (run schnee init)`);
  }
  const now = options.now ?? new Date().toISOString();
  const to = options.to ?? now;
  const from = options.from ?? new Date(Date.parse(to) - 30 * 24 * 60 * 60 * 1000).toISOString();
  for (const [label, value] of [
    ["from", from],
    ["to", to],
  ] as const) {
    if (Number.isNaN(Date.parse(value))) throw new Error(`invalid ${label}: ${value}`);
  }

  const db = openDatabase(databasePath);
  try {
    migrate(db);
    const metrics = aggregateAnalytics(db, knowledgeDomain(cwd), {
      period: { from, to },
      scopeKey,
    });
    const { json, markdown } = buildAnalyticsReport({
      metrics,
      generatedAt: now,
      environment: { platform: process.platform, node: process.version },
    });

    let reportPath: string | undefined;
    let markdownPath: string | undefined;
    if (options.outDir) {
      mkdirSync(options.outDir, { recursive: true });
      const stamp = now.replace(/[:.]/g, "-");
      reportPath = join(options.outDir, `analytics-${stamp}.json`);
      markdownPath = join(options.outDir, `analytics-${stamp}.md`);
      writeFileSync(reportPath, json, "utf8");
      writeFileSync(markdownPath, markdown, "utf8");
    }
    return {
      metrics,
      markdown,
      json,
      ...(reportPath ? { reportPath } : {}),
      ...(markdownPath ? { markdownPath } : {}),
    };
  } finally {
    db.close();
  }
}

export interface AnalyticsDashboardOptions extends AnalyticsCommandOptions {
  host?: string;
  port?: number;
  token?: string;
  csrfToken?: string;
}

/**
 * Starts the read-only dashboard; content is recomputed per request so it
 * never goes stale. The caller owns the lifetime of the server.
 */
export async function runAnalyticsDashboard(
  options: AnalyticsDashboardOptions,
): Promise<AnalyticsServer> {
  return startAnalyticsServer({
    ...(options.host ? { host: options.host } : {}),
    port: options.port ?? 0,
    ...(options.token ? { token: options.token } : {}),
    ...(options.csrfToken ? { csrfToken: options.csrfToken } : {}),
    content: () => {
      const result = runAnalyticsReport(options);
      return { json: result.json, markdown: result.markdown };
    },
  });
}

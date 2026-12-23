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
import { readSearchUsage } from "../../retrieval/usage.js";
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
  /** Dashboard mode: open the database read-only and never migrate. */
  readOnly?: boolean;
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
function knowledgeDomain(cwd: string): {
  input: AnalyticsDomainInput;
  errors: { path: string; reason: string }[];
} {
  const candidates: CandidateSample[] = [];
  const errors: { path: string; reason: string }[] = [];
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
    } catch (error) {
      // Never silent: the record is missing from the metrics, so say so.
      errors.push({ path, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { input: { candidates }, errors };
}

export interface AnalyticsReportResult {
  metrics: AnalyticsMetrics;
  markdown: string;
  json: string;
  reportPath?: string;
  markdownPath?: string;
}

/**
 * The CLI has no principal or grant store: the configured organization and
 * repository scopes are the authority, and anything else is refused (AN-001).
 */
function resolveScopeKey(cwd: string, scopeKey?: string): string {
  const config = loadConfig(cwd);
  const repo = repositoryScopeKey(config);
  if (scopeKey === undefined) {
    if (!repo) throw new Error("scopeKey required or set organizationId/repositoryId in config");
    return repo;
  }
  const allowed = [repo, config.organizationId].filter((value): value is string => !!value);
  if (!allowed.includes(scopeKey)) {
    throw new Error(
      `scope ${scopeKey} is not in the configured grants (${allowed.join(", ") || "none"})`,
    );
  }
  return scopeKey;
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
  const toMs = Date.parse(options.to ?? now);
  if (Number.isNaN(toMs)) throw new Error(`invalid to: ${options.to}`);
  const fromMs = Date.parse(
    options.from ?? new Date(toMs - 30 * 24 * 60 * 60 * 1000).toISOString(),
  );
  if (Number.isNaN(fromMs)) throw new Error(`invalid from: ${options.from}`);
  if (fromMs >= toMs) {
    throw new Error(`invalid period: from ${options.from} must be before to ${options.to}`);
  }
  // Normalized before aggregation: SQL compares strings, so offsets must go.
  const period = { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };

  const db = openDatabase(databasePath);
  try {
    // The dashboard is read-only: it must not apply DDL or create WAL files.
    if (options.readOnly !== true) migrate(db);
    const domain = knowledgeDomain(cwd);
    if (domain.errors.length > 0) {
      console.error(`knowledge: ${domain.errors.length} record(s) skipped`);
      for (const error of domain.errors) console.error(`  ${error.path}: ${error.reason}`);
    }
    // Recorded search usage feeds the search metrics (RET-011).
    const searches = readSearchUsage(db, {
      scopeKey,
      from: period.from,
      to: period.to,
    }).map((sample) => ({
      scopeKey: sample.scopeKey,
      at: sample.at,
      hits: sample.hits,
      noAnswer: sample.noAnswer,
      tokens: sample.tokensUsed,
    }));
    const metrics = aggregateAnalytics(db, { ...domain.input, searches }, { period, scopeKey });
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
  // Fail at startup, not on every request, when the database or scope is unusable.
  runAnalyticsReport({ ...options, readOnly: true });
  return startAnalyticsServer({
    ...(options.host ? { host: options.host } : {}),
    port: options.port ?? 0,
    ...(options.token ? { token: options.token } : {}),
    ...(options.csrfToken ? { csrfToken: options.csrfToken } : {}),
    content: () => {
      const result = runAnalyticsReport({ ...options, readOnly: true });
      return { json: result.json, markdown: result.markdown };
    },
  });
}

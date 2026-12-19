import type { DatabaseSync } from "node:sqlite";

export interface Period {
  /** Inclusive ISO timestamp. */
  from: string;
  /** Exclusive ISO timestamp. */
  to: string;
}

export interface MetricsFilter {
  period: Period;
  /** Resolved from the Principal's grants by the caller; never optional (AN-001, AN-003). */
  scopeKey: string;
}

export interface CandidateSample {
  id: string;
  kind: string;
  status: "proposed" | "approved" | "rejected" | "merged" | "held";
  risk: "R0" | "R1" | "R2";
  scopeKey: string;
  createdAt: string;
}

export interface SearchSample {
  scopeKey: string;
  at: string;
  hits: number;
  noAnswer: boolean;
  tokens?: number;
  costUsd?: number;
}

export interface RecurrenceSample {
  scopeKey: string;
  at: string;
  fingerprint: string;
  count: number;
}

export interface SkillUseSample {
  scopeKey: string;
  at: string;
  skillId: string;
  outcome: "success" | "failure";
}

export interface AnalyticsDomainInput {
  candidates?: readonly CandidateSample[];
  searches?: readonly SearchSample[];
  recurrences?: readonly RecurrenceSample[];
  /** Mislearned samples are counted only; their content is never shown. */
  mislearned?: readonly { scopeKey: string; at: string; id: string }[];
  skillUses?: readonly SkillUseSample[];
}

export interface SkillMetrics {
  skillId: string;
  uses: number;
  successes: number;
  successRate: number;
}

export interface AnalyticsMetrics {
  period: Period;
  scopeKey: string;
  events: { total: number; byType: Record<string, number> };
  jobs: { total: number; byState: Record<string, number> };
  documents: { total: number; byKind: Record<string, number>; byStatus: Record<string, number> };
  candidates: { total: number; byStatus: Record<string, number>; byRisk: Record<string, number> };
  search: {
    runs: number;
    hitRuns: number;
    emptyRuns: number;
    hitRate: number;
    tokens: number;
    costUsd: number;
  };
  recurrence: { total: number; byFingerprint: Record<string, number> };
  mislearned: number;
  skills: SkillMetrics[];
}

function inPeriod(at: string, period: Period): boolean {
  const ms = Date.parse(at);
  return !Number.isNaN(ms) && ms >= Date.parse(period.from) && ms < Date.parse(period.to);
}

function inScope(scopeKey: string, filter: MetricsFilter): boolean {
  return scopeKey === filter.scopeKey;
}

function increment(target: Record<string, number>, key: string, amount = 1): void {
  target[key] = (target[key] ?? 0) + amount;
}

/**
 * Aggregates local analytics over a period and optional scope (AN-001).
 * Only counts and metadata leave this function; raw payloads are never read
 * (AN-003).
 */
export function aggregateAnalytics(
  db: DatabaseSync,
  input: AnalyticsDomainInput,
  filter: MetricsFilter,
): AnalyticsMetrics {
  const { period, scopeKey: scope } = filter;

  const eventRows = db
    .prepare(
      "SELECT type, COUNT(*) AS n FROM events WHERE recorded_at >= ? AND recorded_at < ? AND scope_key = ? GROUP BY type ORDER BY type",
    )
    .all(period.from, period.to, scope) as { type: string; n: number }[];
  const eventsByType: Record<string, number> = {};
  for (const row of eventRows) eventsByType[row.type] = Number(row.n);

  const jobRows = db
    .prepare(
      "SELECT state, COUNT(*) AS n FROM jobs WHERE created_at >= ? AND created_at < ? GROUP BY state ORDER BY state",
    )
    .all(period.from, period.to) as { state: string; n: number }[];
  const jobsByState: Record<string, number> = {};
  for (const row of jobRows) jobsByState[row.state] = Number(row.n);

  const documentRows = db
    .prepare(
      "SELECT kind, status, COUNT(*) AS n FROM doc_meta WHERE scope_key = ? GROUP BY kind, status ORDER BY kind, status",
    )
    .all(scope) as { kind: string; status: string; n: number }[];
  const documentsByKind: Record<string, number> = {};
  const documentsByStatus: Record<string, number> = {};
  for (const row of documentRows) {
    increment(documentsByKind, row.kind, Number(row.n));
    increment(documentsByStatus, row.status, Number(row.n));
  }

  const candidates = (input.candidates ?? []).filter(
    (sample) => inScope(sample.scopeKey, filter) && inPeriod(sample.createdAt, period),
  );
  const candidatesByStatus: Record<string, number> = {};
  const candidatesByRisk: Record<string, number> = {};
  for (const sample of candidates) {
    increment(candidatesByStatus, sample.status);
    increment(candidatesByRisk, sample.risk);
  }

  const searches = (input.searches ?? []).filter(
    (sample) => inScope(sample.scopeKey, filter) && inPeriod(sample.at, period),
  );
  const hitRuns = searches.filter((sample) => !sample.noAnswer).length;
  const tokens = searches.reduce((total, sample) => total + (sample.tokens ?? 0), 0);
  const costUsd = searches.reduce((total, sample) => total + (sample.costUsd ?? 0), 0);

  const recurrences = (input.recurrences ?? []).filter(
    (sample) => inScope(sample.scopeKey, filter) && inPeriod(sample.at, period),
  );
  const byFingerprint: Record<string, number> = {};
  for (const sample of recurrences) increment(byFingerprint, sample.fingerprint, sample.count);

  const mislearned = (input.mislearned ?? []).filter(
    (sample) => inScope(sample.scopeKey, filter) && inPeriod(sample.at, period),
  ).length;

  const skillUses = (input.skillUses ?? []).filter(
    (sample) => inScope(sample.scopeKey, filter) && inPeriod(sample.at, period),
  );
  const bySkill = new Map<string, { uses: number; successes: number }>();
  for (const sample of skillUses) {
    const entry = bySkill.get(sample.skillId) ?? { uses: 0, successes: 0 };
    entry.uses += 1;
    if (sample.outcome === "success") entry.successes += 1;
    bySkill.set(sample.skillId, entry);
  }

  return {
    period,
    scopeKey: scope,
    events: {
      total: Object.values(eventsByType).reduce((total, value) => total + value, 0),
      byType: eventsByType,
    },
    jobs: {
      total: Object.values(jobsByState).reduce((total, value) => total + value, 0),
      byState: jobsByState,
    },
    documents: {
      total: Object.values(documentsByKind).reduce((total, value) => total + value, 0),
      byKind: documentsByKind,
      byStatus: documentsByStatus,
    },
    candidates: {
      total: candidates.length,
      byStatus: candidatesByStatus,
      byRisk: candidatesByRisk,
    },
    search: {
      runs: searches.length,
      hitRuns,
      emptyRuns: searches.length - hitRuns,
      hitRate: searches.length === 0 ? 0 : hitRuns / searches.length,
      tokens,
      costUsd,
    },
    recurrence: {
      total: recurrences.reduce((total, sample) => total + sample.count, 0),
      byFingerprint,
    },
    mislearned,
    skills: [...bySkill.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([skillId, entry]) => ({
        skillId,
        uses: entry.uses,
        successes: entry.successes,
        successRate: entry.successes / entry.uses,
      })),
  };
}

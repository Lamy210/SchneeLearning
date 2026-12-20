import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aggregateAnalytics, type MetricsFilter } from "../../src/analytics/aggregate.js";
import { buildAnalyticsReport } from "../../src/analytics/report.js";
import { analyticsReportSchema } from "../../src/analytics/schema.js";
import {
  type AnalyticsServer,
  assertLoopbackHost,
  startAnalyticsServer,
} from "../../src/analytics/server.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";

const PERIOD = { from: "2026-12-01T00:00:00.000Z", to: "2026-12-20T00:00:00.000Z" };
const IN = "2026-12-10T00:00:00.000Z";
const OUT = "2026-11-01T00:00:00.000Z";
const SCOPE_A = "org-a__repo-a";
const SCOPE_B = "org-b__repo-b";

let db: DatabaseSync;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  db.prepare(
    `INSERT INTO events (id, event_key, type, session_id, scope_key, trust, occurred_at, recorded_at, content_hash, payload, redaction)
     VALUES ('ev1', 'k1', 'prompt.submitted', NULL, ?, 'T1', ?, ?, ?, '{"text":"raw secret"}', '{"applied":false,"detectors":[],"fields":[],"classification":"D1"}')`,
  ).run(SCOPE_A, IN, IN, "c".repeat(64));
  db.prepare(
    `INSERT INTO events (id, event_key, type, session_id, scope_key, trust, occurred_at, recorded_at, content_hash, payload, redaction)
     VALUES ('ev2', 'k2', 'tool.failed', NULL, ?, 'T1', ?, ?, ?, '{"error":"x"}', '{"applied":false,"detectors":[],"fields":[],"classification":"D1"}')`,
  ).run(SCOPE_B, IN, IN, "c".repeat(64));
  db.prepare(
    `INSERT INTO jobs (id, type, idempotency_key, payload, state, priority, max_attempts, available_at, created_at, updated_at)
     VALUES ('jz-test-job', 'learning.ingest', 'j1', '{}', 'pending', 0, 5, ?, ?, ?)`,
  ).run(IN, IN, IN);
  db.prepare(
    `INSERT INTO doc_meta (id, kind, scope_key, status, revoked, expires_at, content_hash, title, language)
     VALUES ('d1', 'lesson', ?, 'active', 0, NULL, 'h', 'title', 'en')`,
  ).run(SCOPE_A);
});

afterEach(() => {
  db.close();
});

describe("analytics aggregation", () => {
  function filter(scopeKey: string): MetricsFilter {
    return { period: PERIOD, scopeKey };
  }

  const domain = {
    candidates: [
      {
        id: "c1",
        kind: "lesson",
        status: "approved" as const,
        risk: "R1" as const,
        scopeKey: SCOPE_A,
        createdAt: IN,
      },
      {
        id: "c2",
        kind: "lesson",
        status: "rejected" as const,
        risk: "R2" as const,
        scopeKey: SCOPE_A,
        createdAt: IN,
      },
      {
        id: "c3",
        kind: "fact",
        status: "proposed" as const,
        risk: "R0" as const,
        scopeKey: SCOPE_B,
        createdAt: IN,
      },
      {
        id: "c4",
        kind: "lesson",
        status: "approved" as const,
        risk: "R1" as const,
        scopeKey: SCOPE_A,
        createdAt: OUT,
      },
    ],
    searches: [
      { scopeKey: SCOPE_A, at: IN, hits: 2, noAnswer: false, tokens: 100, costUsd: 0.01 },
      { scopeKey: SCOPE_A, at: IN, hits: 0, noAnswer: true, tokens: 50 },
      { scopeKey: SCOPE_B, at: IN, hits: 1, noAnswer: false, tokens: 10 },
    ],
    recurrences: [
      { scopeKey: SCOPE_A, at: IN, fingerprint: "fp1", count: 3 },
      { scopeKey: SCOPE_A, at: IN, fingerprint: "fp1", count: 2 },
      { scopeKey: SCOPE_B, at: IN, fingerprint: "fp2", count: 7 },
    ],
    mislearned: [{ scopeKey: SCOPE_A, at: IN, id: "m1" }],
    skillUses: [
      { scopeKey: SCOPE_A, at: IN, skillId: "sk_1", outcome: "success" as const },
      { scopeKey: SCOPE_A, at: IN, skillId: "sk_1", outcome: "failure" as const },
    ],
  };

  it("aggregates every metric within the period and scope", () => {
    const metrics = aggregateAnalytics(db, domain, filter(SCOPE_A));
    expect(metrics.scopeKey).toBe(SCOPE_A);
    expect(metrics.events.total).toBe(1);
    expect(metrics.events.byType).toEqual({ "prompt.submitted": 1 });
    expect(metrics.jobs.total).toBe(1);
    expect(metrics.documents.byKind).toEqual({ lesson: 1 });
    expect(metrics.candidates).toEqual({
      total: 2,
      byStatus: { approved: 1, rejected: 1 },
      byRisk: { R1: 1, R2: 1 },
    });
    expect(metrics.search).toEqual({
      runs: 2,
      hitRuns: 1,
      emptyRuns: 1,
      hitRate: 0.5,
      tokens: 150,
      costUsd: 0.01,
    });
    expect(metrics.recurrence).toEqual({ total: 5, byFingerprint: { fp1: 5 } });
    expect(metrics.mislearned).toBe(1);
    expect(metrics.skills).toEqual([{ skillId: "sk_1", uses: 2, successes: 1, successRate: 0.5 }]);
  });

  it("excludes other scopes and other periods", () => {
    const metrics = aggregateAnalytics(db, domain, filter(SCOPE_B));
    expect(metrics.events.byType).toEqual({ "tool.failed": 1 });
    expect(metrics.documents.total).toBe(0);
    expect(metrics.candidates.byStatus).toEqual({ proposed: 1 });
    expect(metrics.recurrence).toEqual({ total: 7, byFingerprint: { fp2: 7 } });
    expect(metrics.mislearned).toBe(0);
  });

  it("exports JSON and Markdown with period, scope and environment", () => {
    const metrics = aggregateAnalytics(db, domain, filter(SCOPE_A));
    const report = buildAnalyticsReport({
      metrics,
      generatedAt: "2026-12-19T00:00:00.000Z",
      environment: { os: "darwin" },
    });
    const parsed = JSON.parse(report.json);
    expect(parsed.period).toEqual(PERIOD);
    expect(parsed.scopeKey).toBe(SCOPE_A);
    expect(parsed.environment).toEqual({ os: "darwin" });
    expect(parsed.metrics.search.hitRate).toBe(0.5);
    expect(report.markdown).toContain("# SchneeLearning 分析レポート");
    expect(report.markdown).toContain("期間: 2026-12-01");
    expect(report.markdown).toContain("ヒット率: 50.0%");
    // Learning analysis: candidates and their outcome.
    expect(report.markdown).toContain("## 学習分析");
    expect(report.markdown).toContain("承認率（承認 / 承認+却下）: 50.0%");
    expect(report.markdown).toContain("### リスク分布");
    // Quality learning analysis: how good what was learned is.
    expect(report.markdown).toContain("## 品質学習分析");
    expect(report.markdown).toContain("Skill 成功率（全体）: 50.0%");
    expect(report.markdown).toContain("成功率 50% 未満の Skill: なし");
    expect(report.markdown).toContain("誤学習比率（誤学習/候補）: 50.0%");
    // Raw event payloads are never carried into reports.
    expect(report.json).not.toContain("raw secret");
    // The exported JSON matches the published schema exactly.
    expect(analyticsReportSchema.parse(parsed)).toEqual(parsed);
  });

  it("refuses to export aggregates that do not match the schema", () => {
    const metrics = aggregateAnalytics(db, domain, filter(SCOPE_A));
    const report = buildAnalyticsReport({ metrics, generatedAt: "2026-12-19T00:00:00.000Z" });
    const parsed = JSON.parse(report.json);
    expect(() =>
      analyticsReportSchema.parse({
        ...parsed,
        metrics: { ...parsed.metrics, candidates: { ...parsed.metrics.candidates, total: -1 } },
      }),
    ).toThrow();
    expect(() => analyticsReportSchema.parse({ ...parsed, unexpected: "field" })).toThrow();
  });
});

describe("analytics report edge cases", () => {
  it("handles an empty aggregate without division errors", () => {
    const metrics = aggregateAnalytics(db, {}, { period: PERIOD, scopeKey: "org-empty" });
    const report = buildAnalyticsReport({
      metrics,
      generatedAt: "2026-12-19T00:00:00.000Z",
    });
    expect(report.markdown).toContain("承認率（承認 / 承認+却下）: 0.0%");
    expect(report.markdown).toContain("Skill 成功率（全体）: 0.0%");
    expect(report.markdown).toContain("誤学習比率（誤学習/候補）: 0.0%");
    expect(() => analyticsReportSchema.parse(JSON.parse(report.json))).not.toThrow();
  });

  it("normalizes offset and date-only timestamps to the schema's UTC form", () => {
    const metrics = aggregateAnalytics(
      db,
      {},
      {
        period: { from: "2026-12-01", to: "2026-12-20T09:00:00+09:00" },
        scopeKey: SCOPE_A,
      },
    );
    const report = buildAnalyticsReport({
      metrics,
      generatedAt: "2026-12-19T09:00:00+09:00",
    });
    const parsed = analyticsReportSchema.parse(JSON.parse(report.json));
    expect(parsed.period).toEqual({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-20T00:00:00.000Z",
    });
    expect(parsed.generatedAt).toBe("2026-12-19T00:00:00.000Z");
  });
});

describe("analytics dashboard server", () => {
  let server: AnalyticsServer | undefined;

  afterEach(async () => {
    if (server) await server.close();
    server = undefined;
  });

  it("refuses any non-loopback host", () => {
    expect(() => assertLoopbackHost("0.0.0.0")).toThrow(/loopback/);
    expect(() => assertLoopbackHost("192.168.1.5")).toThrow(/loopback/);
    expect(assertLoopbackHost("localhost")).toBe("127.0.0.1");
    expect(assertLoopbackHost("127.0.0.1")).toBe("127.0.0.1");
  });

  it("requires the token and CSRF header, stays read-only and never allows CORS", async () => {
    server = await startAnalyticsServer({
      port: 0,
      token: "tok",
      csrfToken: "csrf",
      content: () => ({ json: '{"ok":true}', markdown: "# report" }),
    });
    const auth = { authorization: "Bearer tok", "x-schnee-csrf": "csrf" };

    expect((await fetch(server.url)).status).toBe(401);
    expect((await fetch(server.url, { headers: { authorization: "Bearer tok" } })).status).toBe(
      403,
    );
    expect(
      (await fetch(server.url, { headers: { ...auth, authorization: "Bearer wrong" } })).status,
    ).toBe(401);

    const page = await fetch(server.url, { headers: auth });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<pre># report</pre>");

    const metrics = await fetch(`${server.url}api/metrics`, { headers: auth });
    expect(await metrics.json()).toEqual({ ok: true });
    expect(metrics.headers.get("access-control-allow-origin")).toBeNull();

    const markdown = await fetch(`${server.url}api/report.md`, { headers: auth });
    expect(await markdown.text()).toBe("# report");

    // Alternative token header and allowed loopback origin.
    expect(
      (await fetch(server.url, { headers: { "x-schnee-token": "tok", "x-schnee-csrf": "csrf" } }))
        .status,
    ).toBe(200);
    expect(
      (await fetch(server.url, { headers: { ...auth, origin: "http://127.0.0.1:5173" } })).status,
    ).toBe(200);
    // Wrong CSRF value is refused.
    expect(
      (await fetch(server.url, { headers: { ...auth, "x-schnee-csrf": "wrong" } })).status,
    ).toBe(403);

    // HEAD has no body but the same headers.
    const head = await fetch(server.url, { method: "HEAD", headers: auth });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect(head.headers.get("cache-control")).toBe("no-store");

    // Refusals are uncacheable and non-sniffable too.
    const unauthorized = await fetch(server.url);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("cache-control")).toBe("no-store");
    expect(unauthorized.headers.get("x-content-type-options")).toBe("nosniff");
    expect(unauthorized.headers.get("www-authenticate")).toBe("Bearer");

    // Only exact paths are served.
    expect((await fetch(`${server.url}api/metrics?x=1`, { headers: auth })).status).toBe(404);
    // fetch normalizes dot segments, so the double slash is the raw-path probe.
    expect((await fetch(`${server.url}//api/metrics`, { headers: auth })).status).toBe(404);

    expect((await fetch(server.url, { method: "POST", headers: auth })).status).toBe(405);
    expect((await fetch(server.url, { method: "OPTIONS", headers: auth })).status).toBe(405);
    expect(
      (await fetch(server.url, { headers: { ...auth, origin: "https://evil.example" } })).status,
    ).toBe(403);
    expect((await fetch(`${server.url}missing`, { headers: auth })).status).toBe(404);
  });
});

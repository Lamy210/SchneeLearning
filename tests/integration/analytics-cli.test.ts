import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAnalyticsDashboard, runAnalyticsReport } from "../../src/cli/commands/analytics.js";
import { knowledgeRecordContentHash } from "../../src/memory/git/knowledge.js";
import { knowledgeRecordPath } from "../../src/memory/git/paths.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { recordSearchUsage } from "../../src/retrieval/usage.js";
import { newId } from "../../src/shared/ids.js";
import { knowledgeRecordSchema } from "../../src/shared/schemas.js";

const NOW = "2026-12-19T00:00:00.000Z";
const SCOPE = "org-a__repo-a";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "schnee-analytics-cli-"));
  writeFileSync(
    join(dir, "schnee.config.json"),
    JSON.stringify({ schemaVersion: 1, organizationId: "org-a", repositoryId: "repo-a" }),
  );
  const databasePath = join(dir, ".schnee", "local", "schnee.db");
  mkdirSync(dirname(databasePath), { recursive: true });
  const db = openDatabase(databasePath);
  try {
    migrate(db);
    db.prepare(
      `INSERT INTO events (id, event_key, type, session_id, scope_key, trust, occurred_at, recorded_at, content_hash, payload, redaction)
       VALUES ('ev1', 'k1', 'prompt.submitted', NULL, ?, 'T1', ?, ?, ?, '{"text":"raw secret"}', '{"applied":false,"detectors":[],"fields":[],"classification":"D1"}')`,
    ).run(SCOPE, NOW, NOW, "c".repeat(64));
  } finally {
    db.close();
  }

  const parsed = knowledgeRecordSchema.parse({
    schemaVersion: 1,
    id: newId("kn"),
    kind: "lesson",
    scope: { level: "repository", orgId: "org-a", repoId: "repo-a" },
    generatedBy: { principalId: "agent-1" },
    title: "既存の知識",
    statement: "集計には本文を出さない。",
    confidence: 0.7,
    risk: "R1",
    status: "active",
    approvalEpoch: 0,
    version: 1,
    evidence: [{ type: "test", id: "test-1" }],
    durability: "persistent",
    text: {
      original: "集計には本文を出さない。",
      normalized: "集計には本文を出さない。",
      language: "ja",
    },
    createdAt: NOW,
    updatedAt: NOW,
    classification: "D1",
    contentHash: "a".repeat(64),
  });
  const record = { ...parsed, contentHash: knowledgeRecordContentHash(parsed) };
  const path = knowledgeRecordPath(dir, record.kind, record.id, record.version);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(record));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const options = () => ({
  cwd: dir,
  scopeKey: SCOPE,
  from: "2026-12-01T00:00:00.000Z",
  to: "2026-12-20T00:00:00.000Z",
  now: NOW,
});

describe("schnee analytics report", () => {
  it("aggregates the database and Git metadata without raw content", () => {
    const result = runAnalyticsReport(options());
    expect(result.metrics.scopeKey).toBe(SCOPE);
    expect(result.metrics.events.byType).toEqual({ "prompt.submitted": 1 });
    // The active Git record appears as an approved candidate.
    expect(result.metrics.candidates).toEqual({
      total: 1,
      byStatus: { approved: 1 },
      byRisk: { R1: 1 },
    });
    expect(result.markdown).toContain("# SchneeLearning 分析レポート");
    expect(result.markdown).toContain("## 学習分析");
    expect(result.markdown).toContain("## 品質学習分析");
    expect(result.json).not.toContain("raw secret");
    expect(result.json).not.toContain("既存の知識");
  });

  it("counts recorded search usage", () => {
    const databasePath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(databasePath);
    try {
      recordSearchUsage(
        db,
        {
          scopeKey: SCOPE,
          at: NOW,
          queryHash: "a".repeat(64),
          hitIds: ["kn_1"],
          hits: 1,
          noAnswer: false,
          truncated: false,
          tokensUsed: 42,
          arms: ["bm25"],
          degraded: [],
        },
        { client: "system" },
      );
    } finally {
      db.close();
    }
    const result = runAnalyticsReport(options());
    expect(result.metrics.search).toEqual(
      expect.objectContaining({ runs: 1, hitRate: 1, tokens: 42 }),
    );
  });

  it("writes JSON and Markdown to the output directory", () => {
    const outDir = join(dir, "out");
    const result = runAnalyticsReport({ ...options(), outDir });
    expect(result.reportPath).toBeDefined();
    expect(result.markdownPath).toBeDefined();
    expect(JSON.parse(readFileSync(result.reportPath as string, "utf8")).scopeKey).toBe(SCOPE);
    expect(readFileSync(result.markdownPath as string, "utf8")).toContain("分析レポート");
  });

  it("resolves the scope from config and refuses scopes outside it", () => {
    const { scopeKey: _ignored, ...withoutScope } = options();
    expect(runAnalyticsReport(withoutScope).metrics.scopeKey).toBe(SCOPE);
    expect(() => runAnalyticsReport({ ...options(), scopeKey: "org-b__repo-b" })).toThrow(
      /not in the configured grants/,
    );
    // Organization-level scope is part of the configured authority.
    expect(runAnalyticsReport({ ...options(), scopeKey: "org-a" }).metrics.scopeKey).toBe("org-a");
  });

  it("rejects invalid and inverted periods", () => {
    expect(() => runAnalyticsReport({ ...options(), from: "not-a-date" })).toThrow(/invalid from/);
    expect(() => runAnalyticsReport({ ...options(), to: "not-a-date" })).toThrow(/invalid to/);
    expect(() =>
      runAnalyticsReport({
        ...options(),
        from: "2026-12-20T00:00:00.000Z",
        to: "2026-12-01T00:00:00.000Z",
      }),
    ).toThrow(/invalid period/);
  });

  it("normalizes offset timestamps before querying", () => {
    const result = runAnalyticsReport({
      ...options(),
      from: "2026-12-01T09:00:00+09:00",
      to: "2026-12-20T09:00:00+09:00",
    });
    expect(result.metrics.period).toEqual({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-20T00:00:00.000Z",
    });
    expect(result.metrics.events.byType).toEqual({ "prompt.submitted": 1 });
  });

  it("reports a missing database instead of creating one", () => {
    const empty = mkdtempSync(join(tmpdir(), "schnee-analytics-empty-"));
    writeFileSync(
      join(empty, "schnee.config.json"),
      JSON.stringify({ schemaVersion: 1, organizationId: "org-a", repositoryId: "repo-a" }),
    );
    try {
      expect(() => runAnalyticsReport({ ...options(), cwd: empty })).toThrow(/database not found/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("schnee dashboard", () => {
  it("serves the report over the authenticated read-only server", async () => {
    const server = await runAnalyticsDashboard({
      ...options(),
      port: 0,
      token: "tok",
      csrfToken: "csrf",
    });
    try {
      const headers = { authorization: "Bearer tok", "x-schnee-csrf": "csrf" };
      expect((await fetch(server.url)).status).toBe(401);
      const metrics = await fetch(`${server.url}api/metrics`, { headers });
      expect(metrics.status).toBe(200);
      expect((await metrics.json()) as { scopeKey: string }).toEqual(
        expect.objectContaining({ scopeKey: SCOPE }),
      );
      const page = await fetch(server.url, { headers });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("分析レポート");

      // A request-time failure is a bare 500, uncacheable, without internals.
      rmSync(join(dir, ".schnee"), { recursive: true, force: true });
      const broken = await fetch(`${server.url}api/metrics`, { headers });
      expect(broken.status).toBe(500);
      expect(broken.headers.get("cache-control")).toBe("no-store");
      expect(await broken.text()).toBe("internal error");
    } finally {
      await server.close();
    }
  });
});

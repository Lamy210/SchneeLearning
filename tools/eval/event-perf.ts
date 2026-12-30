import { mkdirSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, totalmem } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { appendEvent } from "../../src/memory/local/events.js";
import { contentHash } from "../../src/shared/hash.js";

const argv = process.argv.slice(2);

function argument(name: string, fallback: string): string {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

function positiveInteger(name: string, fallback: string): number {
  const raw = argument(name, fallback);
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value < 1 || String(value) !== raw.trim()) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

/** Warmup + measured samples for latency percentiles (PERF-010). */
const WARMUP = 3;
const SAMPLES = 100;

interface LatencyStats {
  p50: number;
  p95: number;
  p99: number;
  min: number;
  max: number;
  samples: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, index)] ?? 0;
}

function computeLatency(values: number[]): LatencyStats {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    min: sorted[0] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
    samples: sorted.length,
  };
}

function measureAppendEvent(db: DatabaseSync): LatencyStats {
  const latencies: number[] = [];
  const baseInput = {
    type: "perf.baseline",
    source: { client: "event-perf" },
    sessionId: "ses-perf",
    scopeKey: "org-perf__repo-perf",
    trust: "T1" as const,
    redaction: {
      applied: false,
      detectors: [],
      fields: [],
      classification: "D1" as const,
    },
  };

  // Warmup
  for (let i = 0; i < WARMUP; i++) {
    appendEvent(db, {
      ...baseInput,
      occurredAt: new Date().toISOString(),
      externalId: `warmup-${i}`,
      contentHash: contentHash(`warmup-${i}`),
      payload: { text: `warmup payload ${i}` },
    });
  }

  // Measured samples
  for (let i = 0; i < SAMPLES; i++) {
    const start = performance.now();
    appendEvent(db, {
      ...baseInput,
      occurredAt: new Date().toISOString(),
      externalId: `sample-${i}`,
      contentHash: contentHash(`sample-${i}`),
      payload: { text: `measured payload ${i}`, data: "x".repeat(100) },
    });
    const elapsed = performance.now() - start;
    latencies.push(elapsed);
  }

  return computeLatency(latencies);
}

function measureFtsSearch(db: DatabaseSync): LatencyStats {
  // Seed doc_trigram with test documents
  db.exec("DELETE FROM doc_trigram");
  db.exec("DELETE FROM doc_trigram_map");
  const insertStmt = db.prepare("INSERT INTO doc_trigram (id, body) VALUES (?, ?)");
  const mapStmt = db.prepare(
    "INSERT INTO doc_trigram_map (id, fts_rowid) VALUES (?, last_insert_rowid())",
  );
  for (let i = 0; i < 1000; i++) {
    const id = `perf-doc-${String(i).padStart(4, "0")}`;
    const body = `キャッシュ token${i} の変更時は無効化範囲を確認する。Cache token${i} invalidation.`;
    insertStmt.run(id, body);
    mapStmt.run(id);
  }

  const searchStmt = db.prepare("SELECT id FROM doc_trigram WHERE doc_trigram MATCH ? LIMIT 10");
  const queries = ["token42", "キャッシュ", "invalidation", "token999", "範囲"];

  // Warmup
  for (let w = 0; w < WARMUP; w++) {
    for (const q of queries) {
      searchStmt.all(q);
    }
  }

  // Measured samples
  const latencies: number[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const q = queries[i % queries.length]!;
    const start = performance.now();
    searchStmt.all(q);
    const elapsed = performance.now() - start;
    latencies.push(elapsed);
  }

  return computeLatency(latencies);
}

// --- Main ---

const outDir = argument("--out", "results/event-perf");

const versionDb = openDatabase(":memory:");
const sqlite = (versionDb.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v;
versionDb.close();

const environment = [
  `${platform()} ${arch()}`,
  cpus()[0]?.model ?? "unknown CPU",
  `RAM ${Math.round(totalmem() / 1024 ** 3)}GB`,
  `node ${process.version}`,
  ...(process.versions.bun ? [`bun ${process.versions.bun}`] : []),
  `sqlite ${sqlite}`,
].join(" | ");

const db = openDatabase(":memory:");
try {
  migrate(db);

  process.stdout.write("Measuring appendEvent latency...\n");
  const appendLatency = measureAppendEvent(db);
  process.stdout.write(
    `  p50=${appendLatency.p50.toFixed(2)}ms p95=${appendLatency.p95.toFixed(2)}ms p99=${appendLatency.p99.toFixed(2)}ms\n`,
  );

  process.stdout.write("Measuring FTS5 trigram search latency...\n");
  const searchLatency = measureFtsSearch(db);
  process.stdout.write(
    `  p50=${searchLatency.p50.toFixed(2)}ms p95=${searchLatency.p95.toFixed(2)}ms p99=${searchLatency.p99.toFixed(2)}ms\n`,
  );

  const configHash = contentHash({
    generator: "event-perf-v1",
    samples: SAMPLES,
    warmup: WARMUP,
  });

  const report = {
    configHash,
    environment,
    timestamp: new Date().toISOString(),
    appendEvent: appendLatency,
    ftsTrigramSearch: searchLatency,
    sloReference: {
      "PERF-SLO-04": "イベント収集書込 p95 ≤ 50ms",
      "SRCH-NFR-03": "ホットパス p95 ≤ 100ms",
    },
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  mkdirSync(outDir, { recursive: true });
  const jsonPath = join(outDir, `${stamp}.json`);
  const markdownPath = join(outDir, `${stamp}.md`);

  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);

  const md = [
    `# Event Store Baseline Latency`,
    ``,
    `- Config Hash: \`${configHash}\``,
    `- Environment: ${environment}`,
    `- Timestamp: ${report.timestamp}`,
    ``,
    `## appendEvent (PERF-SLO-04: p95 ≤ 50ms)`,
    ``,
    `| Metric | Value |`,
    `|--------|-------|`,
    `| p50 | ${appendLatency.p50.toFixed(2)} ms |`,
    `| p95 | ${appendLatency.p95.toFixed(2)} ms |`,
    `| p99 | ${appendLatency.p99.toFixed(2)} ms |`,
    `| min | ${appendLatency.min.toFixed(2)} ms |`,
    `| max | ${appendLatency.max.toFixed(2)} ms |`,
    `| samples | ${appendLatency.samples} |`,
    ``,
    `## FTS5 Trigram Search (SRCH-NFR-03: p95 ≤ 100ms)`,
    ``,
    `| Metric | Value |`,
    `|--------|-------|`,
    `| p50 | ${searchLatency.p50.toFixed(2)} ms |`,
    `| p95 | ${searchLatency.p95.toFixed(2)} ms |`,
    `| p99 | ${searchLatency.p99.toFixed(2)} ms |`,
    `| min | ${searchLatency.min.toFixed(2)} ms |`,
    `| max | ${searchLatency.max.toFixed(2)} ms |`,
    `| samples | ${searchLatency.samples} |`,
    ``,
  ].join("\n");

  writeFileSync(markdownPath, md);
  process.stdout.write(`wrote ${jsonPath}\nwrote ${markdownPath}\n`);
} finally {
  db.close();
}

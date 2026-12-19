import { mkdirSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, totalmem } from "node:os";
import { join } from "node:path";
import type { AggregateMetrics } from "../../eval/metrics.js";
import { P0_MINI_CASES, P0_MINI_CORPUS } from "../../eval/p0-mini.js";
import { buildEvaluationReport, datasetHashOf } from "../../eval/report.js";
import {
  contextTokenSummary,
  indexBytes,
  measureIndexUpdates,
  measureResources,
  type ResourceProbes,
} from "../../eval/resources.js";
import { runRecallBench } from "../../eval/runner.js";
import { migrate, openDatabase } from "../../memory/local/db.js";
import { SearchEngine } from "../../retrieval/engine.js";
import { scopeKeyOf } from "../../shared/config.js";
import { contentHash } from "../../shared/hash.js";

export interface EvalOptions {
  cwd: string;
  k?: number;
  /** When set, JSON and Markdown reports are written here. */
  outDir?: string;
  now?: string;
  /** Injectable resource probes for deterministic reports. */
  probes?: ResourceProbes;
}

export interface EvalResult {
  ok: boolean;
  aggregate: AggregateMetrics;
  markdown: string;
  reportPath?: string;
  markdownPath?: string;
}

/** Runs the P0-mini RecallBench in an isolated in-memory index. */
export function runEval(options: EvalOptions): EvalResult {
  const db = openDatabase(":memory:");
  try {
    migrate(db);
    const engine = new SearchEngine(db);
    const k = options.k ?? 10;
    const measured = measureResources(
      () =>
        runRecallBench({
          engine,
          cases: P0_MINI_CASES,
          corpus: P0_MINI_CORPUS,
          k,
        }),
      options.probes ?? {},
    );
    const result = measured.value;
    const sqliteRow = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };
    const { json, markdown } = buildEvaluationReport({
      suite: "p0-mini",
      environment: {
        os: platform(),
        arch: arch(),
        cpu: cpus()[0]?.model ?? "unknown",
        ramGb: Math.round(totalmem() / 1024 ** 3),
        storage: "unknown",
        node: process.version,
        ...(process.versions.bun ? { bun: process.versions.bun } : {}),
        sqlite: sqliteRow.v,
      },
      datasetHash: datasetHashOf({ cases: P0_MINI_CASES, corpus: P0_MINI_CORPUS }),
      configHash: contentHash({ k, engine: "default" }),
      aggregate: result.aggregate,
      cases: result.metrics,
      runs: result.runs,
      resources: {
        ...measured.resources,
        indexedMs: result.indexedMs,
        indexUpdate: measureIndexUpdates({
          engine,
          document: {
            id: "eval_update_probe",
            kind: "lesson",
            scopeKey: scopeKeyOf((P0_MINI_CASES[0] as (typeof P0_MINI_CASES)[number]).scope),
            title: "index update probe",
            text: "index update probe",
          },
          ...(options.probes?.now ? { now: options.probes.now } : {}),
        }),
        indexBytes: indexBytes(db),
        contextTokens: contextTokenSummary(result.metrics),
      },
      ...(options.now ? { generatedAt: options.now } : {}),
    });

    let reportPath: string | undefined;
    let markdownPath: string | undefined;
    if (options.outDir) {
      mkdirSync(options.outDir, { recursive: true });
      const stamp = (options.now ?? new Date().toISOString()).replace(/[:.]/g, "-");
      reportPath = join(options.outDir, `${stamp}.json`);
      markdownPath = join(options.outDir, `${stamp}.md`);
      writeFileSync(reportPath, json);
      writeFileSync(markdownPath, markdown);
    }
    return {
      ok: result.aggregate.pass,
      aggregate: result.aggregate,
      markdown,
      ...(reportPath ? { reportPath } : {}),
      ...(markdownPath ? { markdownPath } : {}),
    };
  } finally {
    db.close();
  }
}

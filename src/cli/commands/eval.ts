import { mkdirSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, totalmem } from "node:os";
import { join } from "node:path";
import { compareDenseArms } from "../../eval/dense-comparison.js";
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
import { configuredDenseOptions, configuredEmbeddingModel } from "../../retrieval/dense/config.js";
import { SearchEngine } from "../../retrieval/engine.js";
import { loadTermDictionaryFromCwd } from "../../retrieval/terms.js";
import { loadConfig, scopeKeyOf } from "../../shared/config.js";
import { contentHash } from "../../shared/hash.js";

export interface EvalOptions {
  cwd: string;
  k?: number;
  /** When set, JSON and Markdown reports are written here. */
  outDir?: string;
  now?: string;
  /** Injectable resource probes for deterministic reports. */
  probes?: ResourceProbes;
  /** Run dense arm comparison with the configured embedding model. */
  dense?: boolean;
}

export interface EvalResult {
  ok: boolean;
  aggregate: AggregateMetrics;
  markdown: string;
  reportPath?: string;
  markdownPath?: string;
  /** True when --dense was requested. */
  denseRequested?: boolean;
  /** True when the embedding model was available and comparison ran. */
  denseAvailable?: boolean;
}

/** Runs the P0-mini RecallBench in an isolated in-memory index. */
export async function runEval(options: EvalOptions): Promise<EvalResult> {
  const db = openDatabase(":memory:");
  try {
    migrate(db);
    const config = loadConfig(options.cwd);
    const engine = new SearchEngine(
      db,
      config.retrieval.weights,
      60,
      undefined,
      config.retrieval.bm25ColumnWeights,
      loadTermDictionaryFromCwd(options.cwd),
    );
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

    let denseComparison: Awaited<ReturnType<typeof compareDenseArms>> | undefined;
    let denseModelId: string | undefined;
    if (options.dense) {
      const config = loadConfig(options.cwd);
      const model = configuredEmbeddingModel(config);
      if (model) {
        denseModelId = model.id;
        const denseOpts = configuredDenseOptions(config);
        denseComparison = await compareDenseArms({
          db,
          engine,
          cases: P0_MINI_CASES,
          corpus: P0_MINI_CORPUS,
          model,
          k,
          ...(denseOpts.minSimilarity !== undefined
            ? { minSimilarity: denseOpts.minSimilarity }
            : {}),
          maxScanBytes: denseOpts.maxScanBytes,
          ...(options.probes?.now ? { now: options.probes.now } : {}),
        });
      }
    }

    const finalReport = buildEvaluationReport({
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
        ...(denseModelId ? { model: denseModelId } : {}),
      },
      datasetHash: datasetHashOf({ cases: P0_MINI_CASES, corpus: P0_MINI_CORPUS }),
      configHash: contentHash({ k, engine: "default", dense: !!denseComparison }),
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
      ...(denseComparison ? { denseComparison } : {}),
    });

    const { json: finalJson, markdown: finalMarkdown } = finalReport;

    let reportPath: string | undefined;
    let markdownPath: string | undefined;
    if (options.outDir) {
      mkdirSync(options.outDir, { recursive: true });
      const stamp = (options.now ?? new Date().toISOString()).replace(/[:.]/g, "-");
      reportPath = join(options.outDir, `${stamp}.json`);
      markdownPath = join(options.outDir, `${stamp}.md`);
      writeFileSync(reportPath, finalJson);
      writeFileSync(markdownPath, finalMarkdown);
    }
    return {
      ok: result.aggregate.pass,
      aggregate: result.aggregate,
      markdown: finalMarkdown,
      ...(reportPath ? { reportPath } : {}),
      ...(markdownPath ? { markdownPath } : {}),
      ...(options.dense ? { denseRequested: true, denseAvailable: !!denseComparison } : {}),
    };
  } finally {
    db.close();
  }
}

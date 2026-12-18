import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type EvalSuite, validateSuite } from "../../eval/dataset.js";
import { captureEvaluationEnvironment } from "../../eval/environment.js";
import { P0_MINI_CASES, P0_MINI_CORPUS } from "../../eval/p0-mini.js";
import { buildEvaluationReport, datasetHashOf } from "../../eval/report.js";
import { runRecallBench } from "../../eval/runner.js";
import { migrate, openDatabase } from "../../memory/local/db.js";
import { SearchEngine } from "../../retrieval/engine.js";
import { contentHash } from "../../shared/hash.js";

const DEFAULT_WEIGHTS = {
  bm25: 1.0,
  trigram: 0.8,
  feature: 0.6,
  dictionary: 0.6,
  dense: 1.0,
};

export interface RunBenchRecallOptions {
  suite: EvalSuite;
  k?: number;
  outDir: string;
}

export interface RunBenchRecallResult {
  pass: boolean;
  jsonPath: string;
  markdownPath: string;
}

/** Runs RecallBench and writes JSON + Markdown under outDir. */
export function runBenchRecall(options: RunBenchRecallOptions): RunBenchRecallResult {
  if (options.suite !== "p0-mini") {
    throw new Error('only suite "p0-mini" is implemented; use the in-repo P0_MINI dataset');
  }

  validateSuite(P0_MINI_CASES, { suite: "p0-mini" });

  const k = options.k ?? 10;
  const db = openDatabase(":memory:");
  migrate(db);
  try {
    const engine = new SearchEngine(db, DEFAULT_WEIGHTS);
    const bench = runRecallBench({
      engine,
      cases: P0_MINI_CASES,
      corpus: P0_MINI_CORPUS,
      k,
    });

    const dataset = { cases: P0_MINI_CASES, corpus: P0_MINI_CORPUS };
    const configHash = contentHash({ weights: DEFAULT_WEIGHTS, k, engine: "SearchEngine" });
    const { json, markdown } = buildEvaluationReport({
      suite: "p0-mini",
      environment: captureEvaluationEnvironment(),
      datasetHash: datasetHashOf(dataset),
      configHash,
      aggregate: bench.aggregate,
      cases: bench.metrics,
      runs: bench.runs,
    });

    mkdirSync(options.outDir, { recursive: true });
    const jsonPath = join(options.outDir, "recall-report.json");
    const markdownPath = join(options.outDir, "recall-report.md");
    writeFileSync(jsonPath, json, "utf8");
    writeFileSync(markdownPath, markdown, "utf8");

    return { pass: bench.aggregate.pass, jsonPath, markdownPath };
  } finally {
    db.close();
  }
}

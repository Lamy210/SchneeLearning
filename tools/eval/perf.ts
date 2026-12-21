import { mkdirSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, totalmem } from "node:os";
import { join } from "node:path";
import {
  detectMemoryMode,
  measureScale,
  renderScaleMarkdown,
  type ScaleReport,
} from "../../src/eval/scale.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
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

function nonNegativeInteger(name: string, fallback: string): number {
  const raw = argument(name, fallback);
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value < 0 || String(value) !== raw.trim()) {
    throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  }
  return value;
}

function optionalPositiveInteger(name: string): number | undefined {
  return argv.includes(name) ? positiveInteger(name, "") : undefined;
}

const sizes = argument("--sizes", "100,1000,10000")
  .split(",")
  .map((entry) => {
    const value = Number.parseInt(entry, 10);
    if (!Number.isInteger(value) || value < 1 || String(value) !== entry.trim()) {
      throw new Error(`--sizes entries must be positive integers, got "${entry}"`);
    }
    return value;
  });
const outDir = argument("--out", "results/perf");
const k = positiveInteger("--k", "10");
const seed = nonNegativeInteger("--seed", "7");
const cases = positiveInteger("--cases", "20");
// Omitted means "reach at least 100 samples" inside measureScale (PERF-010).
const repeats = optionalPositiveInteger("--repeats");
const parallelWidth = positiveInteger("--parallel-width", "10");
const parallelRounds = positiveInteger("--parallel-rounds", "10");
// Bun's --smol is the low-memory mode; it is recorded with the results.
const memoryMode = detectMemoryMode();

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
  `memory-mode ${memoryMode}`,
].join(" | ");

const reports: ScaleReport[] = [];
for (const size of sizes) {
  const db = openDatabase(":memory:");
  try {
    migrate(db);
    const engine = new SearchEngine(db);
    const report = await measureScale({
      engine,
      db,
      size,
      cases,
      k,
      seed,
      ...(repeats !== undefined ? { repeats } : {}),
      parallelWidth,
      parallelRounds,
    });
    reports.push(report);
    process.stdout.write(
      `${size}: indexed=${report.indexedMs.toFixed(0)}ms p95=${report.latency.p95.toFixed(1)}ms parallel-p95=${report.scenarios.parallel.p95Ms.toFixed(1)}ms degraded=${report.degradedArms.join(",") || "none"}\n`,
    );
  } finally {
    db.close();
  }
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
mkdirSync(outDir, { recursive: true });
const jsonPath = join(outDir, `${stamp}.json`);
const markdownPath = join(outDir, `${stamp}.md`);
// The corpus is deterministic from size+seed, so the config hash pins the dataset.
const configHash = contentHash({
  generator: "scale-corpus-v1",
  sizes,
  cases,
  k,
  seed,
  repeats: repeats ?? "auto",
  parallelWidth,
  parallelRounds,
  memoryMode,
});
writeFileSync(
  jsonPath,
  `${JSON.stringify({ configHash, environment, memoryMode, k, seed, reports }, null, 2)}\n`,
);
writeFileSync(
  markdownPath,
  `- Config Hash: \`${configHash}\`\n\n${renderScaleMarkdown(reports, environment)}`,
);
process.stdout.write(`wrote ${jsonPath}\nwrote ${markdownPath}\n`);

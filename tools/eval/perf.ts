import { mkdirSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, totalmem } from "node:os";
import { join } from "node:path";
import { measureScale, renderScaleMarkdown, type ScaleReport } from "../../src/eval/scale.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { contentHash } from "../../src/shared/hash.js";

function argument(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value ?? fallback;
}

const sizes = argument("--sizes", "100,1000,10000")
  .split(",")
  .map((value) => Number.parseInt(value, 10))
  .filter((value) => Number.isInteger(value) && value > 0);
if (sizes.length === 0) throw new Error("--sizes must list positive integers");
const outDir = argument("--out", "results/perf");
const k = Number.parseInt(argument("--k", "10"), 10);
const seed = Number.parseInt(argument("--seed", "7"), 10);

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

const reports: ScaleReport[] = [];
for (const size of sizes) {
  const db = openDatabase(":memory:");
  try {
    migrate(db);
    const engine = new SearchEngine(db);
    const report = await measureScale({ engine, db, size, k, seed });
    reports.push(report);
    process.stdout.write(
      `${size}: indexed=${report.indexedMs.toFixed(0)}ms p95=${report.latency.p95.toFixed(1)}ms parallel-p95=${report.scenarios.parallel.p95Ms.toFixed(1)}ms\n`,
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
const configHash = contentHash({ generator: "scale-corpus-v1", sizes, k, seed });
writeFileSync(
  jsonPath,
  `${JSON.stringify({ configHash, environment, k, seed, reports }, null, 2)}\n`,
);
writeFileSync(
  markdownPath,
  `- Config Hash: \`${configHash}\`\n\n${renderScaleMarkdown(reports, environment)}`,
);
process.stdout.write(`wrote ${jsonPath}\nwrote ${markdownPath}\n`);

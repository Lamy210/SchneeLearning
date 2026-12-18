import { execFileSync } from "node:child_process";
import { arch, cpus, platform, totalmem } from "node:os";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import type { EvaluationEnvironment } from "./report.js";

function sqliteRuntimeVersion(): string {
  const db = new DatabaseSync(":memory:");
  try {
    const row = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };
    return row.v;
  } finally {
    db.close();
  }
}

function tryVersion(command: string, args: string[]): string | undefined {
  try {
    return execFileSync(command, args, { encoding: "utf8" }).trim().split(/\s+/).at(-1);
  } catch {
    return undefined;
  }
}

/** Captures runtime fingerprints for evaluation reports (RB-106). */
export function captureEvaluationEnvironment(): EvaluationEnvironment {
  const cpuModel = cpus()[0]?.model?.trim() ?? "unknown";
  const bun = tryVersion("bun", ["--version"]);
  return {
    os: platform(),
    arch: arch(),
    cpu: cpuModel,
    ramGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
    storage: "ephemeral",
    node: process.version.replace(/^v/, ""),
    sqlite: sqliteRuntimeVersion(),
    ...(bun !== undefined ? { bun } : {}),
  };
}

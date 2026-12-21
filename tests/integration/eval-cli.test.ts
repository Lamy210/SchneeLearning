import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runEval } from "../../src/cli/commands/eval.js";
import { P0_MINI_CASES } from "../../src/eval/p0-mini.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("schnee eval", () => {
  it("runs the P0-mini suite and returns the Markdown report", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-eval-"));
    const result = await runEval({ cwd: dir, now: "2026-12-19T00:00:00.000Z" });
    expect(result.ok).toBe(true);
    expect(result.aggregate.caseCount).toBe(P0_MINI_CASES.length);
    expect(result.markdown).toContain("p0-mini");
    expect(result.markdown).toContain("RecallBench 結果");
    expect(result.reportPath).toBeUndefined();
  });

  it("writes JSON and Markdown reports when an output directory is given", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-eval-"));
    const outDir = join(dir, "reports");
    const result = await runEval({ cwd: dir, outDir, now: "2026-12-19T00:00:00.000Z" });
    expect(result.reportPath).toBeDefined();
    expect(result.markdownPath).toBeDefined();
    const reportPath = result.reportPath as string;
    expect(existsSync(reportPath)).toBe(true);
    expect(JSON.parse(readFileSync(reportPath, "utf8")).suite).toBe("p0-mini");
    expect(readFileSync(result.markdownPath as string, "utf8")).toContain("p0-mini");
  });

  it("does not set dense flags when --dense is not requested", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-eval-"));
    const result = await runEval({ cwd: dir, now: "2026-12-19T00:00:00.000Z" });
    expect(result.denseRequested).toBeUndefined();
    expect(result.denseAvailable).toBeUndefined();
    expect(result.markdown).not.toContain("Dense Arm");
  });

  it("reports dense requested but unavailable when embeddings are disabled", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-eval-"));
    // Default config has embeddings.enabled = false
    const result = await runEval({ cwd: dir, dense: true, now: "2026-12-19T00:00:00.000Z" });
    expect(result.denseRequested).toBe(true);
    expect(result.denseAvailable).toBe(false);
    expect(result.markdown).not.toContain("Dense Arm 比較");
  });

  it("degrades gracefully when the model cannot be loaded", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-eval-"));
    // Drive the failure through offline mode with an empty model cache: the
    // load fails fast whether or not @huggingface/transformers is installed,
    // so this test never depends on package absence or network access.
    const cacheDir = join(dir, "empty-model-cache");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(dir, "schnee.config.json"),
      JSON.stringify({
        retrieval: { embeddings: { enabled: true, offline: true, cacheDir } },
      }),
    );
    const result = await runEval({ cwd: dir, dense: true, now: "2026-12-19T00:00:00.000Z" });
    expect(result.denseRequested).toBe(true);
    // The model object is created (lazy load), so denseAvailable is true,
    // but every embedding call fails and the run degrades instead of throwing.
    expect(result.denseAvailable).toBe(true);
    // The report contains the dense comparison section with degraded counts.
    expect(result.markdown).toContain("Dense Arm 比較");
    expect(result.markdown).toContain("Degraded queries");
  });
});

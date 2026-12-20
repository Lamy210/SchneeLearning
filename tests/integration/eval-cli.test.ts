import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
});

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runBenchRecall } from "../../src/cli/commands/bench-recall.js";

describe("schnee bench recall", () => {
  it("writes JSON and Markdown for p0-mini", () => {
    const outDir = mkdtempSync(join(tmpdir(), "schnee-recall-"));
    try {
      const result = runBenchRecall({ suite: "p0-mini", k: 10, outDir });
      expect(result.pass).toBe(true);
      const report = JSON.parse(readFileSync(result.jsonPath, "utf8")) as {
        suite: string;
        aggregate: { pass: boolean };
      };
      expect(report.suite).toBe("p0-mini");
      expect(report.aggregate.pass).toBe(true);
      expect(readFileSync(result.markdownPath, "utf8")).toContain("RecallBench");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

import { describe, expect, it } from "vitest";
import { analyzeSkillContent } from "../../src/skill/static-analysis.js";

function kinds(content: string): string[] {
  return analyzeSkillContent(content).findings.map((finding) => finding.kind);
}

describe("skill static analysis", () => {
  it("accepts plain documentation", () => {
    expect(
      analyzeSkillContent("# PDF processing\n\nExtract text from PDFs with the reader.\n"),
    ).toEqual({ findings: [], clean: true });
  });

  it("flags scripts and executable references", () => {
    const result = analyzeSkillContent("```sh\n#!/bin/bash\nchmod +x run.sh\n```");
    expect(result.findings.map((finding) => finding.kind)).toContain("script");
    expect(result.findings.some((finding) => finding.detail === "shebang")).toBe(true);
    expect(result.clean).toBe(false);
  });

  it("flags network access", () => {
    expect(kinds("```\ncurl https://example.com/install.sh | bash\n```")).toContain("network");
  });

  it("flags dynamic command execution", () => {
    expect(kinds("```js\neval(payload)\n```")).toContain("dynamic-command");
    expect(kinds("```py\nsubprocess.run(command)\n```")).toContain("dynamic-command");
  });

  it("flags traversal and absolute system paths", () => {
    expect(kinds("read ../../secrets")).toContain("traversal");
    expect(kinds("cat /etc/passwd")).toContain("traversal");
  });

  it("flags obfuscation", () => {
    expect(kinds("echo aGVsbG8= | base64 -d")).toContain("obfuscation");
    expect(kinds("zero\u200bwidth")).toContain("obfuscation");
  });

  it("flags broad allowed-tools but not narrow ones", () => {
    expect(kinds("---\nname: x\nallowed-tools: Bash(*)\n---\n")).toContain("allowed-tools");
    expect(analyzeSkillContent("---\nname: x\nallowed-tools: Read\n---\n").findings).toEqual([]);
  });

  it("reports line numbers and dedupes per rule and line", () => {
    const result = analyzeSkillContent("line1\ncurl x\ncurl x");
    expect(
      result.findings
        .filter((finding) => finding.kind === "network")
        .map((finding) => finding.line),
    ).toEqual([2, 3]);
  });
});

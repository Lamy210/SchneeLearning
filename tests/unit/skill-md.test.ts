import { describe, expect, it } from "vitest";
import { parseSkillMd, renderSkillMd } from "../../src/skill/skill-md.js";

const STANDARD = `---
name: pdf-processing
description: Extract text and tables from PDF files.
license: MIT
compatibility: Requires the pdf reader.
metadata:
  author: someone
  version: "1.0"
allowed-tools:
  - Read
  - Bash(git:*)
---

# PDF processing

Use the reader.
`;

describe("SKILL.md format (SKL-001)", () => {
  it("parses standard frontmatter and the body", () => {
    const parsed = parseSkillMd(STANDARD);
    expect(parsed.frontmatter).toEqual({
      name: "pdf-processing",
      description: "Extract text and tables from PDF files.",
      license: "MIT",
      compatibility: "Requires the pdf reader.",
      metadata: { author: "someone", version: "1.0" },
      "allowed-tools": ["Read", "Bash(git:*)"],
    });
    expect(parsed.body.startsWith("# PDF processing")).toBe(true);
  });

  it("accepts inline allowed-tools and block scalars", () => {
    const parsed = parseSkillMd(
      "---\nname: x\ndescription: >-\n  Folded\n  description.\nallowed-tools: Read\n---\nbody",
    );
    expect(parsed.frontmatter.description).toBe("Folded description.");
    expect(parsed.frontmatter["allowed-tools"]).toBe("Read");
  });

  it("round-trips through the canonical renderer", () => {
    const frontmatter = {
      name: "pdf-processing",
      description: "Has: colon and # hash",
      license: "MIT",
      metadata: { version: "1.0" },
      "allowed-tools": ["Read", "Bash(git:*)"],
    };
    const rendered = renderSkillMd(frontmatter, "# Body\n");
    expect(parseSkillMd(rendered)).toEqual({ frontmatter, body: "# Body\n" });
  });

  it("rejects invalid names with a clear error", () => {
    for (const name of ["PDF", "-pdf", "pdf--x", "pdf-", "", "a".repeat(65)]) {
      expect(() => parseSkillMd(`---\nname: ${name}\ndescription: d\n---\n`), name).toThrow(/name/);
    }
  });

  it("rejects SchneeLearning control fields in SKILL.md", () => {
    expect(() => parseSkillMd("---\nname: x\ndescription: d\nscope: org-a__repo-a\n---\n")).toThrow(
      /invalid SKILL.md frontmatter/,
    );
    expect(() => parseSkillMd("---\nname: x\ndescription: d\napproval-epoch: 3\n---\n")).toThrow(
      /invalid SKILL.md frontmatter/,
    );
  });

  it("rejects missing required fields", () => {
    expect(() => parseSkillMd("---\nname: x\n---\n")).toThrow(/description/);
    expect(() => parseSkillMd("---\ndescription: d\n---\n")).toThrow(/name/);
  });

  it("rejects content without closed frontmatter and unsupported YAML", () => {
    expect(() => parseSkillMd("# no frontmatter\n")).toThrow(/must start/);
    expect(() => parseSkillMd("---\nname: x\ndescription: d\n")).toThrow(/not closed/);
    expect(() => parseSkillMd("---\nname: x\ndescription: {a: b}\n---\n")).toThrow(
      /unsupported YAML/,
    );
  });
});

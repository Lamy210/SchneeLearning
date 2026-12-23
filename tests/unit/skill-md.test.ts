import { describe, expect, it } from "vitest";
import type { SkillVersionRecord } from "../../src/skill/record.js";
import { parseSkillSidecar, serializeSkillSidecar } from "../../src/skill/sidecar.js";
import { parseSkillMd, renderSkillMd, type SkillFrontmatter } from "../../src/skill/skill-md.js";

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
      metadata: { version: "1.0", flag: "no" },
      "allowed-tools": ["Read", "Bash(git:*)"],
    };
    const rendered = renderSkillMd(frontmatter, "# Body\n");
    // YAML-resolvable strings are quoted so they stay strings.
    expect(rendered).toContain('version: "1.0"');
    expect(rendered).toContain('flag: "no"');
    // A list is import-only: the canonical form is one string.
    expect(parseSkillMd(rendered)).toEqual({
      frontmatter: { ...frontmatter, "allowed-tools": "Read Bash(git:*)" },
      body: "# Body\n",
    });
  });

  it("rejects metadata that could inject fields or carry control data", () => {
    expect(() =>
      parseSkillMd("---\nname: x\ndescription: d\nmetadata:\n  a: b: c\n---\n"),
    ).not.toThrow(); // metadata values may contain colons
    expect(() =>
      parseSkillMd("---\nname: x\ndescription: d\nmetadata:\n  scope: org-a__repo-a\n---\n"),
    ).toThrow(/control fields/);
    expect(() =>
      renderSkillMd({ name: "x", description: "d", metadata: { "a b": "c" } }, ""),
    ).toThrow();
  });

  it("rejects duplicate keys", () => {
    expect(() => parseSkillMd("---\nname: x\nname: y\ndescription: d\n---\n")).toThrow(
      /duplicate frontmatter key/,
    );
    expect(() =>
      parseSkillMd("---\nname: x\ndescription: d\nmetadata:\n  a: 1\n  a: 2\n---\n"),
    ).toThrow(/duplicate metadata key/);
  });

  it("does not end the frontmatter at an indented --- inside a block scalar", () => {
    const parsed = parseSkillMd("---\nname: x\ndescription: |-\n  ---\n  more\n---\nbody");
    expect(parsed.frontmatter.description).toBe("---\nmore");
    expect(parsed.body).toBe("body");
  });

  it("rejects blank descriptions and junk after quoted values", () => {
    expect(() => parseSkillMd("---\nname: x\ndescription: |\n---\n")).toThrow(/blank/);
    expect(() => parseSkillMd('---\nname: x\ndescription: " "\n---\n')).toThrow(/blank/);
    expect(() => parseSkillMd('---\nname: x\ndescription: "a" junk\n---\n')).toThrow(
      /unexpected content/,
    );
  });

  it("accepts standard limits", () => {
    const longDescription = "d".repeat(1024);
    const compatibility = "c".repeat(500);
    const parsed = parseSkillMd(
      `---\nname: ${"a".repeat(64)}\ndescription: ${longDescription}\ncompatibility: ${compatibility}\n---\n`,
    );
    expect(parsed.frontmatter.name).toHaveLength(64);
    expect(parsed.frontmatter.compatibility).toHaveLength(500);
    expect(() =>
      parseSkillMd(`---\nname: x\ndescription: d\ncompatibility: ${"c".repeat(501)}\n---\n`),
    ).toThrow();
    expect(() => parseSkillMd("---\nname: 日本語\ndescription: d\n---\n")).toThrow(/name/);
  });

  it("round-trips separator code points and accepts a BOM", () => {
    const frontmatter = { name: "x", description: "a\u2028b\u2029c" };
    expect(parseSkillMd(renderSkillMd(frontmatter, ""))).toEqual({ frontmatter, body: "" });
    expect(parseSkillMd("\uFEFF---\nname: x\ndescription: d\n---\n").frontmatter.name).toBe("x");
  });

  it("catches reserved metadata names in any case or separator style", () => {
    for (const key of ["Scope", "approval_epoch", "statusVersion", "lineageId"]) {
      expect(
        () => parseSkillMd(`---\nname: x\ndescription: d\nmetadata:\n  ${key}: v\n---\n`),
        key,
      ).toThrow(/control fields/);
    }
  });

  it.each(["pdf-processing", "pdf", "a", "a1", "1", "x-1-y", "a".repeat(64)])(
    "accepts the standard name %s",
    (name) => {
      expect(parseSkillMd(`---\nname: ${name}\ndescription: d\n---\n`).frontmatter.name).toBe(name);
    },
  );

  it.each(["PDF", "-pdf", "pdf-", "pdf--x", "pdf_x", "pdf x", "日本語", "", "a".repeat(65)])(
    "rejects the non-standard name %s",
    (name) => {
      expect(() => parseSkillMd(`---\nname: ${name}\ndescription: d\n---\n`)).toThrow(/name/);
    },
  );

  it("keeps SchneeLearning control data out of SKILL.md and in the sidecar", () => {
    const record: SkillVersionRecord = {
      id: "sk_a",
      lineageId: "lin_a",
      name: "pdf-processing",
      version: 1,
      status: "active",
      statusVersion: 1,
      approvalEpoch: 2,
      contentHash: "a".repeat(64),
      manifestDigest: "b".repeat(64),
      classification: "D1",
      risk: "R1",
      capabilities: ["run-scripts"],
      scopeKey: "org-a__repo-a",
      appliesWhen: ["pdf"],
      notAppliesWhen: [],
      requires: [],
      conflictsWith: [],
      generatedByPrincipalId: "agent-1",
      history: [],
    };
    const skillMd = renderSkillMd(
      { name: record.name, description: "Extract text from PDFs." },
      "# PDF processing\n",
    );
    // Only standard keys survive a parse.
    expect(Object.keys(parseSkillMd(skillMd).frontmatter).sort()).toEqual(["description", "name"]);
    // Control fields are refused, not silently dropped.
    expect(() =>
      renderSkillMd(
        {
          name: record.name,
          description: "d",
          scopeKey: record.scopeKey,
        } as unknown as SkillFrontmatter,
        "",
      ),
    ).toThrow();
    // No control value from the record leaks into SKILL.md.
    for (const value of [record.id, record.scopeKey, record.manifestDigest]) {
      expect(skillMd, value).not.toContain(value);
    }
    // The sidecar carries the same record.
    expect(parseSkillSidecar(serializeSkillSidecar(record))).toEqual(record);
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

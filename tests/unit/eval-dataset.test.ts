import { describe, expect, it } from "vitest";
import {
  corpusDocumentSchema,
  EVAL_CATEGORIES,
  type EvalCase,
  evalCaseSchema,
  parseJsonl,
  scopeCovers,
  validateSuite,
} from "../../src/eval/dataset.js";

function evalCase(overrides: Record<string, unknown> = {}): EvalCase {
  return evalCaseSchema.parse({
    id: "RB-JJ-0001",
    category: "ja-ja",
    split: "dev",
    query: "キャッシュキーを変えたときの注意点",
    queryLanguage: "ja",
    intent: "lesson",
    principal: {
      id: "user-a",
      orgId: "org-a",
      grants: [{ level: "repository", orgId: "org-a", repoId: "r1" }],
    },
    scope: { level: "repository", orgId: "org-a", repoId: "r1" },
    expected: { relevant: [{ docId: "kn_1", grade: 3 }], noAnswer: false },
    provenance: "synthetic",
    ...overrides,
  });
}

describe("evaluation dataset", () => {
  it("parses a valid case and fills defaults", () => {
    const item = evalCase();
    expect(item.expected.applicableSkills).toEqual([]);
    expect(item.notes).toBe("");
  });

  it("rejects an invalid grade and a malformed id", () => {
    expect(() =>
      evalCase({ expected: { relevant: [{ docId: "kn_1", grade: 4 }], noAnswer: false } }),
    ).toThrow();
    expect(() => evalCase({ id: "case-1" })).toThrow();
  });

  it("parses JSONL with line-numbered errors", () => {
    const ok = parseJsonl(`${JSON.stringify(evalCase())}\n`, evalCaseSchema);
    expect(ok).toHaveLength(1);
    expect(() => parseJsonl('{"id":"bad"}\n', evalCaseSchema)).toThrow(/line 1/);
    expect(() => parseJsonl("{not json}\n", evalCaseSchema)).toThrow(/line 1: invalid JSON/);
  });

  it("validates corpus documents", () => {
    const doc = {
      docId: "kn_1",
      kind: "lesson",
      language: "ja",
      title: "title",
      text: "text",
      scope: { level: "repository", orgId: "org-a", repoId: "r1" },
      validity: "active",
      contentHash: "a".repeat(64),
    };
    expect(corpusDocumentSchema.parse(doc).duplicateOf).toBeNull();
    expect(() => corpusDocumentSchema.parse({ ...doc, validity: "stale" })).toThrow();
  });

  it("checks grants against the case scope", () => {
    const org = { level: "organization", orgId: "org-a" } as const;
    const repo = { level: "repository", orgId: "org-a", repoId: "r1" } as const;
    const component = {
      level: "component",
      orgId: "org-a",
      repoId: "r1",
      component: "search",
    } as const;
    expect(scopeCovers(org, repo)).toBe(true);
    expect(scopeCovers(org, component)).toBe(true);
    expect(scopeCovers(repo, component)).toBe(true);
    expect(scopeCovers(component, repo)).toBe(false);
    expect(scopeCovers(repo, { level: "repository", orgId: "org-a", repoId: "r2" })).toBe(false);
  });

  it("rejects inconsistent suites", () => {
    const valid = validateSuite([evalCase()], { suite: "p0-mini" });
    expect(valid.comparableToFull).toBe(false);

    expect(() => validateSuite([evalCase(), evalCase()], { suite: "p0-mini" })).toThrow(
      /duplicate case id/,
    );
    expect(() =>
      validateSuite(
        [
          evalCase({
            category: "no-answer",
            expected: { relevant: [], noAnswer: false },
          }),
        ],
        { suite: "p0-mini" },
      ),
    ).toThrow(/no-answer/);
    expect(() =>
      validateSuite(
        [
          evalCase({
            expected: {
              relevant: [{ docId: "kn_1", grade: 3 }],
              noAnswer: false,
              unauthorizedDocIds: ["kn_1"],
            },
          }),
        ],
        { suite: "p0-mini" },
      ),
    ).toThrow(/overlap/);
    expect(() =>
      validateSuite(
        [
          evalCase({
            scope: { level: "repository", orgId: "org-b", repoId: "r9" },
          }),
        ],
        { suite: "p0-mini" },
      ),
    ).toThrow(/no grant/);
  });

  it("requires all eight categories for the full suite", () => {
    expect(() => validateSuite([evalCase()], { suite: "full" })).toThrow(/misses categories/);
    const full = EVAL_CATEGORIES.map((category, index) =>
      evalCase({
        id: `RB-${category.toUpperCase().replaceAll("-", "")}-000${index}`,
        category,
        expected:
          category === "no-answer"
            ? { relevant: [], noAnswer: true }
            : { relevant: [{ docId: `kn_${index}`, grade: 2 }], noAnswer: false },
      }),
    );
    const validated = validateSuite(full, { suite: "full" });
    expect(validated.categoriesPresent).toHaveLength(8);
    expect(validated.comparableToFull).toBe(true);
  });
});

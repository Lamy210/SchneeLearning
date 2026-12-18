import { z } from "zod";
import { scopeRefSchema } from "../shared/config.js";

/** The eight RecallBench categories (docs/evaluation/recallbench.md §3.1). */
export const EVAL_CATEGORIES = [
  "ja-ja",
  "en-en",
  "ja-en",
  "en-ja",
  "mixed",
  "identifiers",
  "no-answer",
  "stale-conflict-authz",
] as const;

export type EvalCategory = (typeof EVAL_CATEGORIES)[number];
export type EvalSuite = "p0-mini" | "full";
export type Validity = "active" | "superseded" | "revoked" | "expired" | "quarantined";

const principalSchema = z.object({
  id: z.string().min(1),
  orgId: z.string().min(1),
  grants: z.array(scopeRefSchema).min(1),
});

export const evalCaseSchema = z.object({
  id: z.string().regex(/^RB-[A-Z0-9]+-\d{4}$/),
  category: z.enum(EVAL_CATEGORIES),
  split: z.enum(["dev", "test"]),
  query: z.string().min(1),
  queryLanguage: z.enum(["ja", "en", "mixed", "unknown"]),
  intent: z.string().min(1),
  principal: principalSchema,
  scope: scopeRefSchema,
  expected: z.object({
    relevant: z.array(
      z.object({ docId: z.string().min(1), grade: z.number().int().min(0).max(3) }),
    ),
    noAnswer: z.boolean(),
    applicableSkills: z.array(z.string()).default([]),
    unauthorizedDocIds: z.array(z.string()).default([]),
  }),
  provenance: z.enum(["synthetic", "real", "mixed"]),
  notes: z.string().default(""),
});

export type EvalCase = z.infer<typeof evalCaseSchema>;

export const corpusDocumentSchema = z.object({
  docId: z.string().min(1),
  kind: z.string().min(1),
  language: z.enum(["ja", "en", "mixed", "unknown"]),
  title: z.string().min(1),
  text: z.string(),
  scope: scopeRefSchema,
  validity: z.enum(["active", "superseded", "revoked", "expired", "quarantined"]),
  duplicateOf: z.string().nullable().default(null),
  contradicts: z.array(z.string()).default([]),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
});

export type CorpusDocument = z.infer<typeof corpusDocumentSchema>;

/** Parses JSONL with Zod; errors name the line and the failing field. */
export function parseJsonl<T>(text: string, schema: z.ZodType<T>): T[] {
  const rows: T[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.trim() === "") return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      throw new Error(`line ${index + 1}: invalid JSON (${(error as Error).message})`);
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ");
      throw new Error(`line ${index + 1}: ${detail}`);
    }
    rows.push(parsed.data);
  });
  return rows;
}

/** True when a grant covers the requested scope. */
export function scopeCovers(
  grant: z.infer<typeof scopeRefSchema>,
  scope: z.infer<typeof scopeRefSchema>,
): boolean {
  switch (grant.level) {
    case "organization":
      if (scope.level === "organization") return scope.orgId === grant.orgId;
      if (scope.level === "repository" || scope.level === "component") {
        return scope.orgId === grant.orgId;
      }
      return false;
    case "repository":
      if (scope.level === "repository" || scope.level === "component") {
        return scope.orgId === grant.orgId && scope.repoId === grant.repoId;
      }
      return false;
    case "component":
      return (
        scope.level === "component" &&
        scope.orgId === grant.orgId &&
        scope.repoId === grant.repoId &&
        scope.component === grant.component
      );
    case "personal":
      return scope.level === "personal" && scope.ownerId === grant.ownerId;
    case "session":
      return scope.level === "session" && scope.sessionId === grant.sessionId;
  }
}

export interface SuiteValidation {
  suite: EvalSuite;
  cases: EvalCase[];
  categoriesPresent: EvalCategory[];
  /** P0-mini numbers must never be compared with the final 800-case suite. */
  comparableToFull: boolean;
}

/** Validates a case set against the RecallBench requirements (RB-101, RB-102). */
export function validateSuite(
  cases: readonly EvalCase[],
  options: { suite: EvalSuite },
): SuiteValidation {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const item of cases) {
    if (ids.has(item.id)) problems.push(`duplicate case id: ${item.id}`);
    ids.add(item.id);

    const relevantIds = item.expected.relevant.map((entry) => entry.docId);
    if (new Set(relevantIds).size !== relevantIds.length) {
      problems.push(`${item.id}: duplicate relevant doc`);
    }
    const overlap = relevantIds.filter((docId) => item.expected.unauthorizedDocIds.includes(docId));
    if (overlap.length > 0) {
      problems.push(`${item.id}: relevant and unauthorized overlap (${overlap.join(", ")})`);
    }
    if (item.category === "no-answer") {
      if (!item.expected.noAnswer)
        problems.push(`${item.id}: no-answer category must expect noAnswer`);
      if (relevantIds.length > 0) problems.push(`${item.id}: no-answer case has relevant docs`);
    }
    if (item.expected.noAnswer && relevantIds.length > 0) {
      problems.push(`${item.id}: noAnswer with relevant docs`);
    }
    if (!item.principal.grants.some((grant) => scopeCovers(grant, item.scope))) {
      problems.push(`${item.id}: no grant covers the case scope`);
    }
  }

  const present = [...new Set(cases.map((item) => item.category))].sort() as EvalCategory[];
  if (options.suite === "full") {
    const missing = EVAL_CATEGORIES.filter((category) => !present.includes(category));
    if (missing.length > 0) problems.push(`full suite misses categories: ${missing.join(", ")}`);
  }
  if (problems.length > 0)
    throw new Error(`invalid ${options.suite} suite:\n- ${problems.join("\n- ")}`);

  return {
    suite: options.suite,
    cases: [...cases],
    categoriesPresent: present,
    comparableToFull: options.suite === "full",
  };
}

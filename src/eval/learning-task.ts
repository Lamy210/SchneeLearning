import { z } from "zod";
import { canonicalJson, sha256 } from "../shared/hash.js";
import type { LearningConditionId } from "./learning.js";

/** Every condition id (A-C in P0, up to G2 in P1); typed against the evaluator. */
export const TASK_CONDITION_IDS = [
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "G1",
  "G2",
] as const satisfies readonly LearningConditionId[];
export type TaskConditionId = (typeof TASK_CONDITION_IDS)[number];

const gradingCriterionSchema = z
  .object({
    id: z.string().min(1),
    /** Relative weight inside its group; the group is normalized when scored. */
    weight: z.number().positive(),
    criteria: z.string().min(1),
  })
  .strict();

const repoSchema = z
  .object({
    url: z.string().min(1),
    /** Pinned starting commit: 40 hex (SHA-1) or 64 hex (SHA-256), case-insensitive. */
    initialSha: z
      .string()
      .regex(/^(?:[A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$/)
      .transform((sha) => sha.toLowerCase()),
  })
  .strict();

/**
 * One benchmark task (LB harness): where to start, what to achieve, how it is
 * graded. Text fields describe intent; nothing here is executable.
 */
export const learningTaskDefinitionSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().regex(/^LB-[A-Z0-9]+-\d{4}$/),
    /** dev may be inspected while tuning; test is fixed (LB-105 style split). */
    split: z.enum(["dev", "test"]),
    repo: repoSchema,
    objective: z.string().min(1),
    prompt: z.string().min(1),
    expected: z
      .object({
        result: z.string().min(1),
        /** Commands that must pass, e.g. "bun test". */
        tests: z.array(z.string().min(1)).default([]),
        /** Paths the solution must not touch, e.g. test files. */
        forbiddenChanges: z.array(z.string().min(1)).default([]),
      })
      .strict(),
    grading: z
      .object({
        automatic: z.array(gradingCriterionSchema).min(1),
        /** Blind human grading is required for every task (LB-104). */
        human: z.array(gradingCriterionSchema).min(1),
      })
      .strict(),
    /** Order-insensitive: the set of conditions the task runs under. */
    conditions: z
      .array(z.enum(TASK_CONDITION_IDS))
      .min(1)
      .transform((conditions) => [...conditions].sort()),
    limits: z
      .object({
        timeoutMs: z.number().int().positive(),
        maxTurns: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((task, context) => {
    const seen = new Set<string>();
    for (const criterion of [...task.grading.automatic, ...task.grading.human]) {
      if (seen.has(criterion.id)) {
        context.addIssue({
          code: "custom",
          path: ["grading"],
          message: `duplicate grading id: ${criterion.id}`,
        });
      }
      seen.add(criterion.id);
    }
    if (new Set(task.conditions).size !== task.conditions.length) {
      context.addIssue({
        code: "custom",
        path: ["conditions"],
        message: "conditions must be unique",
      });
    }
  });

export type LearningTaskDefinition = z.infer<typeof learningTaskDefinitionSchema>;

/** Stable identity of a task for reproducibility records (LB-040). */
export function learningTaskHash(task: LearningTaskDefinition): string {
  return sha256(canonicalJson(task));
}

/**
 * Parses and validates a task definition. `split` is metadata here; the
 * dev/test separation (never tuning on test) is checked by
 * `checkLearningTaskSplit` before a harness runs a suite.
 */
export function parseLearningTaskDefinition(raw: unknown): LearningTaskDefinition {
  return learningTaskDefinitionSchema.parse(raw);
}

function normalized(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface LearningTaskSplitReport {
  dev: LearningTaskDefinition[];
  test: LearningTaskDefinition[];
  /** Empty when the split is clean; each entry is one violation. */
  problems: string[];
}

export interface LearningTaskLeakageOptions {
  /**
   * Text the learner will see (sessions, documents, corrections). Structured
   * sources should be serialized (e.g. JSON) so every field is scanned.
   */
  trainingData?: readonly string[];
  /** Default true: a final evaluation needs both splits; a per-task check can disable it. */
  requireBothSplits?: boolean;
}

/** Shorter evaluation strings are not matched: they would hit almost any text. */
const MIN_LEAK_NEEDLE = 4;

/**
 * Checks LB-105 before an evaluation: dev and test are separate, a task is
 * never duplicated across them, and no evaluation content appears in the
 * training data. Problems are reported rather than thrown so a harness can
 * decide whether to abort.
 */
export function checkLearningTaskSplit(
  tasks: readonly LearningTaskDefinition[],
  options: LearningTaskLeakageOptions = {},
): LearningTaskSplitReport {
  const problems = new Set<string>();
  const dev = tasks.filter((task) => task.split === "dev");
  const test = tasks.filter((task) => task.split === "test");
  if ((options.requireBothSplits ?? true) && test.length === 0) {
    problems.add("no test tasks: the final split is empty");
  }

  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) problems.add(`duplicate task id: ${task.id}`);
    ids.add(task.id);
  }

  // Identical content under different ids is a leak, wherever it appears.
  // Id and split are identity metadata; order-insensitive fields are sorted.
  const contentKey = (task: LearningTaskDefinition): string => {
    const { id: _id, split: _split, ...content } = task;
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    return sha256(
      canonicalJson({
        ...content,
        expected: {
          ...content.expected,
          tests: [...content.expected.tests].sort(),
          forbiddenChanges: [...content.expected.forbiddenChanges].sort(),
        },
        grading: {
          automatic: [...content.grading.automatic].sort(byId),
          human: [...content.grading.human].sort(byId),
        },
      }),
    );
  };
  const byContent = new Map<string, string[]>();
  for (const task of tasks) {
    const key = contentKey(task);
    byContent.set(key, [...(byContent.get(key) ?? []), task.id]);
  }
  for (const [key, taskIds] of byContent) {
    if (new Set(taskIds).size > 1) {
      problems.add(`identical task content (${key.slice(0, 12)}): ${taskIds.join(", ")}`);
    }
  }

  // Near duplicates: the same prompt or objective under different ids,
  // including punctuation- or case-only variants and tasks in the same split.
  for (const field of ["prompt", "objective"] as const) {
    const groups = new Map<string, string[]>();
    for (const task of tasks) {
      const key = normalized(task[field]);
      if (key === "") continue;
      groups.set(key, [...(groups.get(key) ?? []), task.id]);
    }
    for (const taskIds of groups.values()) {
      const unique = [...new Set(taskIds)];
      if (unique.length > 1) problems.add(`${field} shared by tasks: ${unique.join(", ")}`);
    }
  }

  // Training-data contamination: ids match on word boundaries, text on
  // normalized substrings, across every field that describes the evaluation.
  for (const task of tasks) {
    const needles: { kind: string; value: string; id?: boolean }[] = [
      { kind: "id", value: task.id, id: true },
      { kind: "prompt", value: task.prompt },
      { kind: "objective", value: task.objective },
      { kind: "expected result", value: task.expected.result },
      { kind: "repo url", value: task.repo.url },
      { kind: "initial sha", value: task.repo.initialSha },
      ...task.grading.automatic.map((criterion) => ({
        kind: `grading ${criterion.id}`,
        value: criterion.criteria,
      })),
      ...task.grading.human.map((criterion) => ({
        kind: `grading ${criterion.id}`,
        value: criterion.criteria,
      })),
    ];
    (options.trainingData ?? []).forEach((entry, index) => {
      const lower = entry.toLowerCase();
      const normalizedEntry = normalized(entry);
      for (const needle of needles) {
        if (needle.id) {
          const pattern = new RegExp(
            `(^|[^a-z0-9-])${escapeRegExp(needle.value.toLowerCase())}(?![a-z0-9-])`,
          );
          if (pattern.test(lower)) {
            problems.add(
              `training data #${index} contains ${task.id} (${needle.kind}): "${needle.value}"`,
            );
          }
          continue;
        }
        const value = normalized(needle.value);
        if (value.length < MIN_LEAK_NEEDLE) continue;
        if (normalizedEntry.includes(value)) {
          problems.add(
            `training data #${index} contains ${task.id} (${needle.kind}): "${value.slice(0, 60)}"`,
          );
        }
      }
    });
  }

  return { dev, test, problems: [...problems] };
}

/** Throws with every problem listed; returns the clean split otherwise. */
export function assertLearningTaskSplit(
  tasks: readonly LearningTaskDefinition[],
  options: LearningTaskLeakageOptions = {},
): LearningTaskSplitReport {
  const report = checkLearningTaskSplit(tasks, options);
  if (report.problems.length > 0) {
    throw new Error(`learning task split is not clean:\n- ${report.problems.join("\n- ")}`);
  }
  return report;
}

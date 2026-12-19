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
 * Parses and validates a task definition. `split` is metadata: the dev/test
 * separation (never tuning on test) is enforced by the harness (task 1.4).
 */
export function parseLearningTaskDefinition(raw: unknown): LearningTaskDefinition {
  return learningTaskDefinitionSchema.parse(raw);
}

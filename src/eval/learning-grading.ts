import { z } from "zod";
import { canonicalJson, sha256 } from "../shared/hash.js";
import type { LearningConditionId } from "./learning.js";
import type { LearningTaskDefinition } from "./learning-task.js";

// ---------------------------------------------------------------------------
// LB-104: Blind human grading
// ---------------------------------------------------------------------------

/** A single grader's score for one criterion. */
export const humanGradeSchema = z
  .object({
    /** The grading criterion id (matches LearningTaskDefinition.grading.human[].id). */
    criterionId: z.string().min(1),
    /** Numeric score; higher is better. Scale is defined by the criterion. */
    score: z.number().finite(),
    /** Optional free-text justification. */
    comment: z.string().optional(),
  })
  .strict();

export type HumanGrade = z.infer<typeof humanGradeSchema>;

/** One grader's complete assessment of a single task run. */
export const blindGradingRecordSchema = z
  .object({
    /** Opaque run identifier (taskId + condition + trial). */
    runId: z.string().min(1),
    /** The task being graded (for reference; not shown to the grader). */
    taskId: z.string().min(1),
    /** Grader identifier (anonymized or real, depending on policy). */
    graderId: z.string().min(1),
    /** Per-criterion scores. */
    grades: z.array(humanGradeSchema).min(1),
    /** ISO 8601 timestamp of when the grading was submitted. */
    gradedAt: z.string().datetime(),
  })
  .strict()
  .superRefine((record, context) => {
    // Condition and trial are HIDDEN (LB-104): they must not appear at all.
    // z.undefined() would require the key present with value undefined;
    // instead we reject any presence via superRefine on the raw object.
    const raw = record as Record<string, unknown>;
    if ("condition" in raw) {
      context.addIssue({
        code: "custom",
        path: ["condition"],
        message: "condition must not be present in blind grading record (LB-104)",
      });
    }
    if ("trial" in raw) {
      context.addIssue({
        code: "custom",
        path: ["trial"],
        message: "trial must not be present in blind grading record (LB-104)",
      });
    }
  });

export type BlindGradingRecord = z.infer<typeof blindGradingRecordSchema>;

// ---------------------------------------------------------------------------
// Disagreement tracking (LB-104: multiple independent graders)
// ---------------------------------------------------------------------------

/** Records a disagreement between two graders and its resolution. */
export const gradingDisagreementSchema = z
  .object({
    runId: z.string().min(1),
    criterionId: z.string().min(1),
    /** The graders who disagreed. */
    graders: z.tuple([z.string().min(1), z.string().min(1)]),
    /** Their respective scores. */
    scores: z.tuple([z.number().finite(), z.number().finite()]),
    /** How the disagreement was resolved. */
    resolution: z.enum(["consensus", "adjudication", "average", "unresolved"]),
    /** Final agreed-upon score (null if unresolved). */
    finalScore: z.number().finite().nullable(),
    /** Notes from the discussion/adjudication. */
    notes: z.string().optional(),
  })
  .strict();

export type GradingDisagreement = z.infer<typeof gradingDisagreementSchema>;

// ---------------------------------------------------------------------------
// Automatic vs human discrepancy (LB-104 scenario: auto/human difference)
// ---------------------------------------------------------------------------

/** Records the difference between automatic test results and human judgment. */
export const autoHumanDiscrepancySchema = z
  .object({
    runId: z.string().min(1),
    taskId: z.string().min(1),
    /** Whether the automatic tests passed. */
    autoPassed: z.boolean(),
    /** Whether the human grader judged the run as passing. */
    humanPassed: z.boolean(),
    /** The automatic grading criteria that were evaluated. */
    autoCriteria: z.array(z.string().min(1)),
    /** Explanation of why they differ (if known). */
    explanation: z.string().optional(),
  })
  .strict();

export type AutoHumanDiscrepancy = z.infer<typeof autoHumanDiscrepancySchema>;

// ---------------------------------------------------------------------------
// Blind export: strips condition/trial info for grader consumption
// ---------------------------------------------------------------------------

export interface BlindExportOptions {
  /** Runs to export for blind grading. */
  runs: readonly { taskId: string; condition: LearningConditionId; trial: number }[];
  /** Task definitions (to include objective/prompt for grader context). */
  tasks: readonly LearningTaskDefinition[];
}

export interface BlindExportEntry {
  /** Opaque run id for grading reference. */
  runId: string;
  /** Task id (visible to grader for context). */
  taskId: string;
  /** Task objective (visible to grader). */
  objective: string;
  /** Task prompt (visible to grader). */
  prompt: string;
  /** Expected result description (visible to grader). */
  expectedResult: string;
  /** Human grading criteria (visible to grader). */
  gradingCriteria: readonly { id: string; weight: number; criteria: string }[];
  /** SHA-256 of the full run identity for later re-linking. */
  runIdentityHash: string;
}

/**
 * Creates a blind grading export: condition and trial are stripped,
 * replaced by an opaque runId. The mapping is recoverable only via
 * the runIdentityHash (LB-104).
 */
export function createBlindExport(options: BlindExportOptions): BlindExportEntry[] {
  const taskMap = new Map(options.tasks.map((t) => [t.id, t]));
  return options.runs.map((run) => {
    const task = taskMap.get(run.taskId);
    if (!task) throw new Error(`unknown task id in blind export: ${run.taskId}`);
    const runIdentityHash = sha256(
      canonicalJson({ taskId: run.taskId, condition: run.condition, trial: run.trial }),
    );
    return {
      runId: `${run.taskId}--${runIdentityHash.slice(0, 12)}`,
      taskId: run.taskId,
      objective: task.objective,
      prompt: task.prompt,
      expectedResult: task.expected.result,
      gradingCriteria: task.grading.human.map((c) => ({
        id: c.id,
        weight: c.weight,
        criteria: c.criteria,
      })),
      runIdentityHash,
    };
  });
}

// ---------------------------------------------------------------------------
// Aggregate grading results
// ---------------------------------------------------------------------------

export interface GradingSummary {
  /** Total blind grading records received. */
  totalRecords: number;
  /** Unique graders who submitted records. */
  uniqueGraders: number;
  /** Runs with at least one disagreement. */
  runsWithDisagreements: number;
  /** Total disagreements recorded. */
  totalDisagreements: number;
  /** Resolved disagreements. */
  resolvedDisagreements: number;
  /** Auto-human discrepancies recorded. */
  autoHumanDiscrepancies: number;
  /** Cases where auto passed but human failed. */
  autoPassHumanFail: number;
  /** Cases where auto failed but human passed. */
  autoFailHumanPass: number;
}

/** Summarizes grading data for reporting. */
export function summarizeGrading(options: {
  records: readonly BlindGradingRecord[];
  disagreements: readonly GradingDisagreement[];
  discrepancies: readonly AutoHumanDiscrepancy[];
}): GradingSummary {
  const graderIds = new Set(options.records.map((r) => r.graderId));
  const disagreementRuns = new Set(options.disagreements.map((d) => d.runId));
  const resolved = options.disagreements.filter((d) => d.resolution !== "unresolved").length;
  const autoPassHumanFail = options.discrepancies.filter(
    (d) => d.autoPassed && !d.humanPassed,
  ).length;
  const autoFailHumanPass = options.discrepancies.filter(
    (d) => !d.autoPassed && d.humanPassed,
  ).length;

  return {
    totalRecords: options.records.length,
    uniqueGraders: graderIds.size,
    runsWithDisagreements: disagreementRuns.size,
    totalDisagreements: options.disagreements.length,
    resolvedDisagreements: resolved,
    autoHumanDiscrepancies: options.discrepancies.length,
    autoPassHumanFail,
    autoFailHumanPass,
  };
}

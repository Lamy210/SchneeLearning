import { z } from "zod";
import { canonicalJson, sha256 } from "../shared/hash.js";
import {
  conditionsForSuite,
  LEARNING_CONDITIONS,
  type LearningCondition,
  type LearningConditionId,
} from "./learning.js";
import {
  assertLearningTaskSplit,
  checkLearningTaskSplit,
  type LearningTaskDefinition,
  type LearningTaskLeakageOptions,
  type LearningTaskSplitReport,
} from "./learning-task.js";

// ---------------------------------------------------------------------------
// LB-101: Fixed execution environment
// ---------------------------------------------------------------------------

/** Tool availability flag for a benchmark run. */
export const BENCHMARK_TOOL_IDS = ["search", "edit", "shell", "read", "write", "skill"] as const;
export type BenchmarkToolId = (typeof BENCHMARK_TOOL_IDS)[number];

const toolConfigSchema = z
  .object({
    /** Tools available to the agent during this run. Sorted and deduplicated for reproducibility. */
    enabled: z
      .array(z.enum(BENCHMARK_TOOL_IDS))
      .min(1)
      .transform((tools) => [...new Set(tools)].sort()),
    /**
     * Optional per-tool configuration. Keys must be valid tool ids AND in `enabled`.
     * Uses z.string() here; superRefine enforces the constraints to avoid
     * z.enum() record keys requiring all enum values to be present.
     */
    overrides: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .superRefine((tools, context) => {
    if (tools.overrides) {
      const enabledSet = new Set(tools.enabled);
      const validToolIds = new Set<string>(BENCHMARK_TOOL_IDS);
      for (const key of Object.keys(tools.overrides)) {
        if (!validToolIds.has(key)) {
          context.addIssue({
            code: "custom",
            path: ["overrides", key],
            message: `override key "${key}" is not a valid benchmark tool id`,
          });
        } else if (!enabledSet.has(key as BenchmarkToolId)) {
          context.addIssue({
            code: "custom",
            path: ["overrides", key],
            message: `override key "${key}" is not in enabled tools`,
          });
        }
      }
    }
  });

const modelConfigSchema = z
  .object({
    /** Model identifier used for evaluation decisions (grading, routing). */
    evaluationModel: z.string().min(1),
    /** Model identifier used for learning / generation tasks. */
    generationModel: z.string().min(1),
    /** Sampling temperature; 0 for deterministic sampling. */
    temperature: z.number().min(0).max(2),
    /** Seed for reproducible sampling. Required when temperature > 0. */
    seed: z.number().int().nonnegative().optional(),
    /** Maximum tokens per completion. */
    maxTokens: z.number().int().positive().optional(),
  })
  .strict();

/** Client identifier for cross-client comparison (LB-106, G2). */
export const BENCHMARK_CLIENT_IDS = ["claude-code", "opencode", "codex"] as const;
export type BenchmarkClientId = (typeof BENCHMARK_CLIENT_IDS)[number];

/**
 * The fixed execution environment for a learning benchmark run (LB-101).
 * Every field that affects reproducibility is required so that missing
 * configuration is a validation error rather than a silent default.
 */
export const learningExecutionConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    model: modelConfigSchema,
    tools: toolConfigSchema,
    /** Suite selects which conditions are available (mini = A-C, full = A-G2). */
    suite: z.enum(["mini", "full"]),
    /** Number of trials per (task, condition) pair. Minimum 2 for variance estimation. */
    trials: z.number().int().min(2),
    /** Timeout per task run in milliseconds. */
    timeoutMs: z.number().int().positive(),
    /** System prompt template version or identifier (LB-004). */
    systemPromptId: z.string().min(1),
    /** Client executing the benchmark (LB-106). */
    client: z.enum(BENCHMARK_CLIENT_IDS),
    /** Runtime environment pinning for reproducibility. */
    environment: z
      .object({
        nodeVersion: z.string().min(1),
        bunVersion: z.string().min(1).optional(),
      })
      .strict(),
    /** Optional human-readable label for the run. */
    label: z.string().min(1).optional(),
  })
  .strict();

export type LearningExecutionConfig = z.infer<typeof learningExecutionConfigSchema>;

/** Parses and validates an execution config. Throws on any violation. */
export function parseLearningExecutionConfig(raw: unknown): LearningExecutionConfig {
  return learningExecutionConfigSchema.parse(raw);
}

/** Stable hash of the execution config for reproducibility records (LB-107). */
export function learningExecutionConfigHash(config: LearningExecutionConfig): string {
  return sha256(canonicalJson(config));
}

// ---------------------------------------------------------------------------
// Normalization & determinism verification
// ---------------------------------------------------------------------------

export interface ExecutionConfigNormalization {
  /** The validated, normalized config. */
  config: LearningExecutionConfig;
  /** SHA-256 of the canonical JSON form. */
  hash: string;
  /**
   * True when temperature is 0 (deterministic sampling only).
   * Note: this does NOT guarantee full run determinism — tool ordering,
   * filesystem state, and timing may still vary. Unfixable factors should
   * be recorded and included as ANOVA factors per LB-101.
   */
  deterministicSampling: boolean;
  /** Issues found during normalization (empty when clean). */
  warnings: string[];
}

/**
 * Normalizes an execution config and verifies determinism properties.
 *
 * - Sorts and deduplicates tool lists for order-independence.
 * - Warns whenever temperature > 0 (sampling is non-deterministic regardless of seed).
 * - Reports whether sampling is deterministic (temperature === 0).
 */
export function normalizeExecutionConfig(raw: unknown): ExecutionConfigNormalization {
  const config = parseLearningExecutionConfig(raw);
  const warnings: string[] = [];

  // F1 fix: warn whenever temperature > 0, regardless of seed.
  // Seed helps but most providers do not guarantee determinism even with it.
  if (config.model.temperature > 0) {
    if (config.model.seed === undefined) {
      warnings.push(
        "temperature > 0 without an explicit seed: results will be non-deterministic across runs",
      );
    } else {
      warnings.push(
        "temperature > 0: sampling is non-deterministic even with a seed (provider-dependent); record as ANOVA factor if comparing conditions",
      );
    }
  }

  return {
    config,
    hash: learningExecutionConfigHash(config),
    deterministicSampling: config.model.temperature === 0,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// LB-102: Condition switching
// ---------------------------------------------------------------------------

export interface ConditionSelection {
  /** The resolved condition definition. */
  condition: LearningCondition;
  /** Whether this condition requires skill infrastructure. */
  requiresSkill: boolean;
  /** Whether this condition requires evolution infrastructure. */
  requiresEvolution: boolean;
  /** Whether this condition requires bilingual search (G1+). */
  requiresBilingualSearch: boolean;
  /** Whether this condition requires cross-client sharing (G2). */
  requiresCrossClientSharing: boolean;
  /** The approval mode for this condition. */
  approval: LearningCondition["approval"];
  /** The suite this condition belongs to. */
  suite: "mini" | "full";
  /** Whether this condition requires P1 features (Skill evolution, sharing). */
  requiresP1Features: boolean;
}

const CONDITION_MAP = new Map<LearningConditionId, LearningCondition>(
  LEARNING_CONDITIONS.map((c) => [c.id, c]),
);

/** Looks up a condition by id. Throws if unknown. */
export function resolveCondition(id: LearningConditionId): ConditionSelection {
  const condition = CONDITION_MAP.get(id);
  if (!condition) {
    throw new Error(`unknown learning condition: ${id}`);
  }
  return {
    condition,
    requiresSkill: condition.skill,
    requiresEvolution: condition.evolution,
    requiresBilingualSearch: id === "G1" || id === "G2",
    requiresCrossClientSharing: id === "G2",
    approval: condition.approval,
    suite: condition.suite,
    requiresP1Features: condition.suite === "full" && (condition.skill || condition.evolution),
  };
}

/**
 * Resolves a list of condition ids against a suite constraint.
 * Rejects empty lists, duplicates, and conditions incompatible with the suite.
 * Returns sorted, deduplicated selections for order-independent hashing.
 */
export function resolveConditions(
  ids: readonly LearningConditionId[],
  suite: "mini" | "full",
): ConditionSelection[] {
  if (ids.length === 0) {
    throw new Error("condition list must not be empty");
  }
  const seen = new Set<LearningConditionId>();
  for (const id of ids) {
    if (seen.has(id)) {
      throw new Error(`duplicate condition id: ${id}`);
    }
    seen.add(id);
  }
  const allowed = new Set(conditionsForSuite(suite));
  const selections: ConditionSelection[] = [];
  for (const id of ids) {
    if (!allowed.has(id)) {
      throw new Error(
        `condition ${id} is not available in suite "${suite}" (allowed: ${[...allowed].join(", ")})`,
      );
    }
    selections.push(resolveCondition(id));
  }
  // Sort by condition id for order-independent output.
  selections.sort((a, b) => a.condition.id.localeCompare(b.condition.id));
  return selections;
}

/** Returns all conditions for a given suite. */
export function allConditionsForSuite(suite: "mini" | "full"): ConditionSelection[] {
  return conditionsForSuite(suite).map((id) => resolveCondition(id));
}

/** Ablation pairs for isolating single-factor deltas (LB-020). */
export const ABLATION_PAIRS: readonly [LearningConditionId, LearningConditionId][] = [
  ["A", "B"],
  ["B", "C"],
  ["D", "E"],
  ["E", "F"],
  ["F", "G1"],
  ["G1", "G2"],
] as const;

// ---------------------------------------------------------------------------
// Task–harness condition reconciliation (F4)
// ---------------------------------------------------------------------------

/**
 * Validates that every task supports all requested conditions.
 * Returns problems rather than throwing so callers can aggregate.
 */
export function checkTaskConditionCompatibility(
  tasks: readonly LearningTaskDefinition[],
  conditionIds: readonly LearningConditionId[],
): string[] {
  const problems: string[] = [];
  const conditionSet = new Set(conditionIds);
  for (const task of tasks) {
    const taskConditions = new Set(task.conditions);
    for (const cid of conditionSet) {
      if (!taskConditions.has(cid)) {
        problems.push(`task ${task.id} does not support condition ${cid}`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Pre-run gate: split check + config validation
// ---------------------------------------------------------------------------

export interface HarnessGateResult {
  /** The validated execution config. */
  config: LearningExecutionConfig;
  /** Config hash for reproducibility. */
  configHash: string;
  /** Whether sampling is deterministic (temperature === 0). */
  deterministicSampling: boolean;
  /** Warnings from normalization. */
  warnings: string[];
  /** The dev/test split report. */
  splitReport: LearningTaskSplitReport;
  /** Resolved conditions for the configured suite. */
  conditions: ConditionSelection[];
}

export interface HarnessGateOptions {
  /** Tasks to validate against LB-105. */
  tasks: readonly LearningTaskDefinition[];
  /** Leakage detection options (training data, etc.). requireBothSplits is always forced true. */
  leakage?: Omit<LearningTaskLeakageOptions, "requireBothSplits">;
  /** Override the condition list; defaults to all conditions for the suite. */
  conditionIds?: readonly LearningConditionId[];
}

/**
 * Pre-run gate for the learning benchmark harness.
 *
 * 1. Validates and normalizes the execution config (LB-101).
 * 2. Asserts the dev/test split is clean (LB-105 via `assertLearningTaskSplit`).
 *    - `requireBothSplits` is always forced to `true` (F2: gate cannot be bypassed).
 * 3. Resolves conditions for the configured suite (LB-102).
 * 4. Validates that all tasks support the requested conditions (F4).
 *
 * Throws on any violation. Returns a complete gate result on success.
 */
export function assertHarnessGate(
  configInput: unknown,
  options: HarnessGateOptions,
): HarnessGateResult {
  const normalization = normalizeExecutionConfig(configInput);
  const { config, hash, deterministicSampling, warnings } = normalization;

  // F2 fix: force requireBothSplits to true — the gate cannot be softened.
  const leakageOptions: LearningTaskLeakageOptions = {
    ...options.leakage,
    requireBothSplits: true,
  };
  const splitReport = assertLearningTaskSplit(options.tasks, leakageOptions);

  // LB-102: resolve conditions for the suite.
  const conditionIds = options.conditionIds ?? conditionsForSuite(config.suite);
  const conditions = resolveConditions(conditionIds, config.suite);

  // F4 fix: verify task-condition compatibility.
  const compatProblems = checkTaskConditionCompatibility(options.tasks, conditionIds);
  if (compatProblems.length > 0) {
    throw new Error(`task-condition mismatch:\n- ${compatProblems.join("\n- ")}`);
  }

  return {
    config,
    configHash: hash,
    deterministicSampling,
    warnings,
    splitReport,
    conditions,
  };
}

/**
 * Non-throwing version of `assertHarnessGate`. Returns structured problems
 * instead of throwing, so a CLI can display them before aborting.
 */
export function checkHarnessGate(
  configInput: unknown,
  options: HarnessGateOptions,
): { ok: true; result: HarnessGateResult } | { ok: false; problems: string[] } {
  const problems: string[] = [];

  // Collect config validation errors (F10: use ZodError structure).
  let normalization: ReturnType<typeof normalizeExecutionConfig> | undefined;
  try {
    normalization = normalizeExecutionConfig(configInput);
  } catch (error) {
    if (error instanceof z.ZodError) {
      for (const issue of error.issues) {
        problems.push(`${issue.path.join(".") || "(root)"}: ${issue.message}`);
      }
    } else {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }

  // Collect split problems using the non-throwing variant (F11: use checkLearningTaskSplit).
  const splitReport = checkLearningTaskSplit(options.tasks, {
    ...options.leakage,
    requireBothSplits: true,
  });
  problems.push(...splitReport.problems);

  // Collect condition resolution problems.
  if (normalization) {
    const conditionIds = options.conditionIds ?? conditionsForSuite(normalization.config.suite);
    try {
      resolveConditions(conditionIds, normalization.config.suite);
      const compatProblems = checkTaskConditionCompatibility(options.tasks, conditionIds);
      problems.push(...compatProblems);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (problems.length > 0) {
    return { ok: false, problems };
  }

  // If we get here, normalization must have succeeded.
  if (!normalization) {
    return { ok: false, problems: ["internal error: normalization missing"] };
  }

  const conditions = resolveConditions(
    options.conditionIds ?? conditionsForSuite(normalization.config.suite),
    normalization.config.suite,
  );

  return {
    ok: true,
    result: {
      config: normalization.config,
      configHash: normalization.hash,
      deterministicSampling: normalization.deterministicSampling,
      warnings: normalization.warnings,
      splitReport,
      conditions,
    },
  };
}

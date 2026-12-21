import { bootstrapCi } from "./metrics.js";
import { seededRandom } from "./random.js";
import { minimumDetectableEffect, wilsonInterval } from "./stats.js";

export type LearningConditionId = "A" | "B" | "C" | "D" | "E" | "F" | "G1" | "G2";

export interface LearningCondition {
  id: LearningConditionId;
  label: string;
  learning: string;
  approval: "none" | "human" | "light" | "risk-based";
  skill: boolean;
  evolution: boolean;
  suite: "mini" | "full";
}

/** The eight conditions from docs/evaluation/learningbench.md §3.2. */
export const LEARNING_CONDITIONS: readonly LearningCondition[] = [
  {
    id: "A",
    label: "no learning",
    learning: "none",
    approval: "none",
    skill: false,
    evolution: false,
    suite: "mini",
  },
  {
    id: "B",
    label: "Lesson",
    learning: "lesson (manual)",
    approval: "human",
    skill: false,
    evolution: false,
    suite: "mini",
  },
  {
    id: "C",
    label: "Lesson+Memory",
    learning: "lesson+memory",
    approval: "human",
    skill: false,
    evolution: false,
    suite: "mini",
  },
  {
    id: "D",
    label: "auto Skill generation",
    learning: "skill-generation",
    approval: "light",
    skill: true,
    evolution: false,
    suite: "full",
  },
  {
    id: "E",
    label: "D+validation",
    learning: "d+validation",
    approval: "risk-based",
    skill: true,
    evolution: false,
    suite: "full",
  },
  {
    id: "F",
    label: "E+Skill evolution",
    learning: "e+evolution",
    approval: "risk-based",
    skill: true,
    evolution: true,
    suite: "full",
  },
  {
    id: "G1",
    label: "F+bilingual search",
    learning: "f+bilingual-search",
    approval: "risk-based",
    skill: true,
    evolution: true,
    suite: "full",
  },
  {
    id: "G2",
    label: "G1+cross-client sharing",
    learning: "g1+cross-client-sharing",
    approval: "risk-based",
    skill: true,
    evolution: true,
    suite: "full",
  },
];

export const MINI_CONDITIONS: readonly LearningConditionId[] = ["A", "B", "C"];

export function conditionsForSuite(suite: "mini" | "full"): LearningConditionId[] {
  return LEARNING_CONDITIONS.filter(
    (condition) => suite === "full" || condition.suite === "mini",
  ).map((condition) => condition.id);
}

export interface LearningTaskRun {
  taskId: string;
  condition: LearningConditionId;
  trial: number;
  succeeded: boolean;
  testsPassed: boolean;
  /** Learning was applied to this task. */
  knowledgeApplied?: boolean;
  /** Wrong knowledge was applied and made the result worse. */
  mislearned?: boolean;
  skillApplied?: boolean;
  skillSucceeded?: boolean;
  retries?: number;
  correctionMs?: number;
  tokens?: number;
  costUsd?: number;
  knowledgeGenerated?: number;
  knowledgeJudgedInappropriate?: number;
  generalizationApplied?: number;
  generalizationInappropriate?: number;
  skillCandidatesGenerated?: number;
  skillCandidatesAdopted?: number;
  /** Number of user pointers (feedback/corrections) that recurred in later sessions. */
  pointerRecurrences?: number;
  /** Total user pointers issued in this run (denominator for recurrence rate). */
  pointerTotal?: number;
  /** Number of error diagnostics (by fingerprint) that recurred after fix. */
  errorRecurrences?: number;
  /** Total distinct error fingerprints encountered in this run. */
  errorFingerprintsTotal?: number;
  /** Skills updated during this run. */
  skillsUpdated?: number;
  /** Updated skills whose success rate improved post-update. */
  skillsImprovedAfterUpdate?: number;
  /** Knowledge items transferred to another repository. */
  crossRepoTransferred?: number;
  /** Transferred knowledge items that succeeded in the target repository. */
  crossRepoSucceeded?: number;
  /** Knowledge items shared across clients (e.g. Claude Code → OpenCode). */
  crossClientShared?: number;
  /** Cross-client shared knowledge items that succeeded. */
  crossClientSucceeded?: number;
}

/** Wilson score interval for a proportion (used for mislearning rates). */
export { wilsonInterval } from "./stats.js";

export interface LearningAggregate {
  condition: LearningConditionId;
  runs: number;
  successes: number;
  successRate: number;
  /** Dispersion of the per-run outcome (LB-AC-03: mean, variance, CI). */
  successRateSd: number;
  testSuccessRate: number;
  learningAppliedTasks: number;
  mislearningRate: number;
  mislearningRateSd: number;
  mislearningWilson: [number, number];
  skillApplicationSuccessRate: number | null;
  meanRetries: number;
  meanCorrectionMs: number | null;
  meanTokens: number;
  costPerSuccessUsd: number | null;
  inappropriateKnowledgeRate: number | null;
  inappropriateGeneralizationRate: number | null;
  appropriateSkillGenerationRate: number | null;
  /** Rate of user pointers that recurred in later sessions. */
  pointerRecurrenceRate: number | null;
  /** Rate of error fingerprints that recurred after fix. */
  errorRecurrenceRate: number | null;
  /** Rate of updated skills whose success rate improved. */
  skillUpdateImprovementRate: number | null;
  /** Rate of transferred knowledge that succeeded in another repository. */
  crossRepoTransferAccuracy: number | null;
  /** Success rate of knowledge items shared across clients (e.g. Claude Code → OpenCode). */
  crossClientSharingEffect: number | null;
  passesMislearningThreshold: boolean;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

function average(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function standardDeviation(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  const mean = average(values);
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1),
  );
}

/** Aggregates the LB-103 metrics for one condition. */
export function aggregateLearning(
  runs: readonly LearningTaskRun[],
  condition: LearningConditionId,
  options: { mislearningThreshold?: number } = {},
): LearningAggregate {
  const selected = runs.filter((run) => run.condition === condition);
  const successes = selected.filter((run) => run.succeeded).length;
  const applied = selected.filter((run) => run.knowledgeApplied);
  const mislearned = applied.filter((run) => run.mislearned).length;
  const skillRuns = selected.filter((run) => run.skillApplied);
  const skillSucceeded = skillRuns.filter((run) => run.skillSucceeded).length;
  const correctionTimes = selected.flatMap((run) =>
    run.correctionMs !== undefined ? [run.correctionMs] : [],
  );
  const totalCost = selected.reduce((sum, run) => sum + (run.costUsd ?? 0), 0);
  const generated = selected.reduce((sum, run) => sum + (run.knowledgeGenerated ?? 0), 0);
  const inappropriate = selected.reduce(
    (sum, run) => sum + (run.knowledgeJudgedInappropriate ?? 0),
    0,
  );
  const generalization = selected.reduce((sum, run) => sum + (run.generalizationApplied ?? 0), 0);
  const generalizationBad = selected.reduce(
    (sum, run) => sum + (run.generalizationInappropriate ?? 0),
    0,
  );
  const skillGenerated = selected.reduce(
    (sum, run) => sum + (run.skillCandidatesGenerated ?? 0),
    0,
  );
  const skillAdopted = selected.reduce((sum, run) => sum + (run.skillCandidatesAdopted ?? 0), 0);

  // 2.1 Recurrence metrics
  const pointerRecurrences = selected.reduce((sum, run) => sum + (run.pointerRecurrences ?? 0), 0);
  const pointerTotal = selected.reduce((sum, run) => sum + (run.pointerTotal ?? 0), 0);
  const errorRecurrences = selected.reduce((sum, run) => sum + (run.errorRecurrences ?? 0), 0);
  const errorFingerprintsTotal = selected.reduce(
    (sum, run) => sum + (run.errorFingerprintsTotal ?? 0),
    0,
  );

  // 2.4 Skill update improvement
  const skillsUpdated = selected.reduce((sum, run) => sum + (run.skillsUpdated ?? 0), 0);
  const skillsImproved = selected.reduce(
    (sum, run) => sum + (run.skillsImprovedAfterUpdate ?? 0),
    0,
  );

  // 2.5 Cross-repo transfer and cross-client sharing
  const crossRepoTransferred = selected.reduce(
    (sum, run) => sum + (run.crossRepoTransferred ?? 0),
    0,
  );
  const crossRepoSucceeded = selected.reduce((sum, run) => sum + (run.crossRepoSucceeded ?? 0), 0);
  const crossClientShared = selected.reduce((sum, run) => sum + (run.crossClientShared ?? 0), 0);
  const crossClientSucceeded = selected.reduce(
    (sum, run) => sum + (run.crossClientSucceeded ?? 0),
    0,
  );

  const mislearningRate = ratio(mislearned, applied.length) ?? 0;
  const threshold = options.mislearningThreshold ?? 0.05;

  return {
    condition,
    runs: selected.length,
    successes,
    successRate: ratio(successes, selected.length) ?? 0,
    successRateSd: standardDeviation(selected.map((run) => (run.succeeded ? 1 : 0))),
    testSuccessRate: ratio(selected.filter((run) => run.testsPassed).length, selected.length) ?? 0,
    learningAppliedTasks: applied.length,
    mislearningRate,
    mislearningRateSd: standardDeviation(applied.map((run) => (run.mislearned ? 1 : 0))),
    mislearningWilson: wilsonInterval(mislearned, applied.length),
    skillApplicationSuccessRate: ratio(skillSucceeded, skillRuns.length),
    meanRetries: average(selected.map((run) => run.retries ?? 0)),
    meanCorrectionMs: correctionTimes.length === 0 ? null : average(correctionTimes),
    meanTokens: average(selected.map((run) => run.tokens ?? 0)),
    costPerSuccessUsd: ratio(totalCost, successes),
    inappropriateKnowledgeRate: ratio(inappropriate, generated),
    inappropriateGeneralizationRate: ratio(generalizationBad, generalization),
    appropriateSkillGenerationRate: ratio(skillAdopted, skillGenerated),
    pointerRecurrenceRate: ratio(pointerRecurrences, pointerTotal),
    errorRecurrenceRate: ratio(errorRecurrences, errorFingerprintsTotal),
    skillUpdateImprovementRate: ratio(skillsImproved, skillsUpdated),
    crossRepoTransferAccuracy: ratio(crossRepoSucceeded, crossRepoTransferred),
    crossClientSharingEffect: ratio(crossClientSucceeded, crossClientShared),
    passesMislearningThreshold: mislearningRate < threshold,
  };
}

export type ComparisonMetric = "successRate" | "mislearningRate";

export interface ConditionComparison {
  a: LearningConditionId;
  b: LearningConditionId;
  metric: ComparisonMetric;
  pairs: number;
  meanDifference: number;
  ci95: [number, number];
  /** Standard deviation of the paired differences. */
  sdDifference: number;
  /** Minimum detectable effect for this pair count (LB-108). */
  mde: number | null;
  /** Paired standardized mean difference; null when the difference is constant. */
  effectSize: number | null;
  pValue: number;
  /** Holm-adjusted p-value when computed as part of a family. */
  adjustedPValue?: number;
  power: "sufficient" | "insufficient";
  /** An improvement needs the CI lower bound above zero; absence is "inconclusive", never "no effect". */
  verdict: "improved" | "worse" | "inconclusive";
}

function perTaskMean(
  runs: readonly LearningTaskRun[],
  condition: LearningConditionId,
  metric: ComparisonMetric,
): Map<string, number> {
  const grouped = new Map<string, number[]>();
  for (const run of runs.filter((item) => item.condition === condition)) {
    const value =
      metric === "successRate"
        ? run.succeeded
          ? 1
          : 0
        : run.knowledgeApplied
          ? run.mislearned
            ? 1
            : 0
          : Number.NaN;
    if (Number.isNaN(value)) continue;
    grouped.set(run.taskId, [...(grouped.get(run.taskId) ?? []), value]);
  }
  return new Map([...grouped].map(([taskId, values]) => [taskId, average(values)]));
}

function permutationPValue(differences: readonly number[], seed: number): number {
  const observed = Math.abs(average(differences));
  const n = differences.length;
  if (n === 0) return 1;
  const random = n <= 16 ? undefined : seededRandom(seed);
  let extreme = 0;
  let total = 0;
  const evaluate = (signs: readonly number[]): void => {
    const mean = Math.abs(
      differences.reduce((sum, value, index) => sum + value * (signs[index] ?? 1), 0) / n,
    );
    if (mean >= observed - 1e-12) extreme += 1;
    total += 1;
  };
  if (n <= 16) {
    for (let mask = 0; mask < 2 ** n; mask += 1) {
      evaluate(Array.from({ length: n }, (_, index) => ((mask >> index) & 1 ? -1 : 1)));
    }
  } else {
    const iterations = 2000;
    for (let i = 0; i < iterations; i += 1) {
      evaluate(Array.from({ length: n }, () => (random && random() < 0.5 ? -1 : 1)));
    }
  }
  return total === 0 ? 1 : extreme / total;
}

/**
 * Paired comparison between two conditions on the same tasks (LB-108).
 * Reports the CI and effect size; with too few pairs the verdict is
 * "inconclusive" rather than "no effect".
 */
export function compareConditions(
  runs: readonly LearningTaskRun[],
  a: LearningConditionId,
  b: LearningConditionId,
  options: { metric?: ComparisonMetric; seed?: number; minPairs?: number } = {},
): ConditionComparison {
  const metric = options.metric ?? "successRate";
  const meanA = perTaskMean(runs, a, metric);
  const meanB = perTaskMean(runs, b, metric);
  const taskIds = [...meanA.keys()].filter((taskId) => meanB.has(taskId)).sort();
  const differences = taskIds.map((taskId) => (meanB.get(taskId) ?? 0) - (meanA.get(taskId) ?? 0));
  const meanDifference = average(differences);
  const ci95 = bootstrapCi(differences, { seed: options.seed ?? 42 });
  const variance =
    differences.length <= 1
      ? 0
      : differences.reduce((sum, value) => sum + (value - meanDifference) ** 2, 0) /
        (differences.length - 1);
  const sd = Math.sqrt(variance);
  const minPairs = options.minPairs ?? 10;
  const power = taskIds.length < minPairs ? "insufficient" : "sufficient";
  const verdict: ConditionComparison["verdict"] =
    power === "insufficient"
      ? "inconclusive"
      : ci95[0] > 0
        ? "improved"
        : ci95[1] < 0
          ? "worse"
          : "inconclusive";
  return {
    a,
    b,
    metric,
    pairs: taskIds.length,
    meanDifference,
    ci95,
    sdDifference: sd,
    mde: taskIds.length === 0 ? null : minimumDetectableEffect({ sd, n: taskIds.length }),
    effectSize: sd === 0 ? null : meanDifference / sd,
    pValue: permutationPValue(differences, options.seed ?? 42),
    power,
    verdict,
  };
}

/** Holm–Bonferroni adjustment, preserving the input order. */
export function holmBonferroni(pValues: readonly number[]): number[] {
  const indexed = pValues.map((value, index) => ({ value, index }));
  indexed.sort((x, y) => x.value - y.value);
  const adjusted = new Array<number>(pValues.length).fill(1);
  let running = 0;
  indexed.forEach((entry, rank) => {
    running = Math.max(running, Math.min(1, (pValues.length - rank) * entry.value));
    adjusted[entry.index] = running;
  });
  return adjusted;
}

export interface LeakSource {
  id: string;
  text: string;
}

/** Lexical leak check between evaluation tasks and learning data (LB-105). */
export function findEvaluationLeakage(
  evaluation: readonly LeakSource[],
  learning: readonly LeakSource[],
): string[] {
  const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();
  const corpus = learning.map((source) => normalize(source.text)).join("\n");
  return evaluation
    .filter((source) => {
      const text = normalize(source.text);
      return text.length >= 20 && corpus.includes(text);
    })
    .map((source) => source.id);
}

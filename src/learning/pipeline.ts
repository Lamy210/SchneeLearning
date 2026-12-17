export interface StageDefinition {
  number: number;
  name: string;
  phase: "ingest" | "analyze" | "govern";
  llmOptional: boolean;
}

/** The nineteen stages from docs/specifications/learning-engine.md §4. */
export const STAGE_DEFINITIONS: readonly StageDefinition[] = [
  { number: 1, name: "collect", phase: "ingest", llmOptional: false },
  { number: 2, name: "normalize", phase: "ingest", llmOptional: false },
  { number: 3, name: "redact", phase: "ingest", llmOptional: false },
  { number: 4, name: "deduplicate", phase: "ingest", llmOptional: false },
  { number: 5, name: "build-episode", phase: "analyze", llmOptional: false },
  { number: 6, name: "analyze-outcome", phase: "analyze", llmOptional: false },
  { number: 7, name: "analyze-cause", phase: "analyze", llmOptional: false },
  { number: 8, name: "extract-candidates", phase: "analyze", llmOptional: true },
  { number: 9, name: "generalize", phase: "analyze", llmOptional: true },
  { number: 10, name: "compare-existing", phase: "analyze", llmOptional: false },
  { number: 11, name: "detect-contradiction", phase: "analyze", llmOptional: false },
  { number: 12, name: "decide-skill", phase: "analyze", llmOptional: true },
  { number: 13, name: "assess-risk", phase: "analyze", llmOptional: false },
  { number: 14, name: "validate", phase: "govern", llmOptional: false },
  { number: 15, name: "approve", phase: "govern", llmOptional: false },
  { number: 16, name: "activate", phase: "govern", llmOptional: false },
  { number: 17, name: "update-index", phase: "govern", llmOptional: false },
  { number: 18, name: "measure-effectiveness", phase: "govern", llmOptional: true },
  { number: 19, name: "improve-or-expire", phase: "govern", llmOptional: true },
];

export interface StageCheckpoint {
  episodeId: string;
  stage: number;
  stageVersion: string;
  output: Record<string, unknown>;
  comparisonOnly: boolean;
  processedAt: string;
}

export interface CheckpointStore {
  /** Latest adopted (non-comparison) checkpoint for the stage. */
  get(episodeId: string, stage: number): StageCheckpoint | undefined;
  list(episodeId: string, stage: number): StageCheckpoint[];
  save(checkpoint: StageCheckpoint): void;
  /** Explicitly adopt a previously comparison-only version. */
  promote(episodeId: string, stage: number, stageVersion: string): boolean;
}

export class MemoryCheckpointStore implements CheckpointStore {
  private readonly checkpoints: StageCheckpoint[] = [];

  get(episodeId: string, stage: number): StageCheckpoint | undefined {
    return this.list(episodeId, stage).find((checkpoint) => !checkpoint.comparisonOnly);
  }

  list(episodeId: string, stage: number): StageCheckpoint[] {
    return this.checkpoints.filter(
      (checkpoint) => checkpoint.episodeId === episodeId && checkpoint.stage === stage,
    );
  }

  save(checkpoint: StageCheckpoint): void {
    const index = this.checkpoints.findIndex(
      (existing) =>
        existing.episodeId === checkpoint.episodeId &&
        existing.stage === checkpoint.stage &&
        existing.stageVersion === checkpoint.stageVersion,
    );
    if (index >= 0) this.checkpoints[index] = checkpoint;
    else this.checkpoints.push(checkpoint);
  }

  promote(episodeId: string, stage: number, stageVersion: string): boolean {
    const entries = this.list(episodeId, stage);
    const target = entries.find((entry) => entry.stageVersion === stageVersion);
    if (!target) return false;
    for (const entry of entries) entry.comparisonOnly = entry.stageVersion !== stageVersion;
    return true;
  }
}

export interface RunnableStage extends StageDefinition {
  version: string;
  run(input: {
    episodeId: string;
    previous: Record<string, unknown> | undefined;
  }): Promise<Record<string, unknown>>;
}

export interface PipelineResult {
  executed: number[];
  skipped: number[];
  comparisonOnly: number[];
  adopted: Record<number, Record<string, unknown>>;
}

/**
 * Runs stages in order with checkpointing. A checkpoint for the same stage
 * version is skipped (idempotent). A different version is executed but saved
 * as comparisonOnly and never fed downstream.
 */
export async function runPipeline(options: {
  episodeId: string;
  stages: readonly RunnableStage[];
  store: CheckpointStore;
  fromStage?: number;
  /** Re-run stages from this number even when an adopted checkpoint exists. */
  rerunFrom?: number;
  now?: () => string;
}): Promise<PipelineResult> {
  const now = options.now ?? (() => new Date().toISOString());
  const result: PipelineResult = { executed: [], skipped: [], comparisonOnly: [], adopted: {} };
  let previous: Record<string, unknown> | undefined;
  const stages = [...options.stages].sort((a, b) => a.number - b.number);

  for (const stage of stages) {
    if (options.fromStage !== undefined && stage.number < options.fromStage) {
      const earlier = options.store.get(options.episodeId, stage.number);
      if (earlier) previous = earlier.output;
      continue;
    }
    const rerun = options.rerunFrom !== undefined && stage.number >= options.rerunFrom;
    const checkpoint = options.store.get(options.episodeId, stage.number);
    if (checkpoint && checkpoint.stageVersion === stage.version && !rerun) {
      result.skipped.push(stage.number);
      previous = checkpoint.output;
      result.adopted[stage.number] = checkpoint.output;
      continue;
    }
    const output = await stage.run({ episodeId: options.episodeId, previous });
    const comparisonOnly = checkpoint !== undefined;
    options.store.save({
      episodeId: options.episodeId,
      stage: stage.number,
      stageVersion: stage.version,
      output,
      comparisonOnly,
      processedAt: now(),
    });
    result.executed.push(stage.number);
    if (comparisonOnly) {
      result.comparisonOnly.push(stage.number);
    } else {
      previous = output;
      result.adopted[stage.number] = output;
    }
  }
  return result;
}

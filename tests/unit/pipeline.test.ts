import { describe, expect, it } from "vitest";
import {
  MemoryCheckpointStore,
  type RunnableStage,
  runPipeline,
  STAGE_DEFINITIONS,
} from "../../src/learning/pipeline.js";

function stage(number: number, version = "v1"): RunnableStage {
  const definition = STAGE_DEFINITIONS.find((item) => item.number === number);
  if (!definition) throw new Error(`no stage ${number}`);
  return {
    ...definition,
    version,
    run: async ({ previous }) => ({ stage: number, sawPrevious: previous ?? null }),
  };
}

const allStages = (version = "v1") => STAGE_DEFINITIONS.map((item) => stage(item.number, version));

describe("learning pipeline", () => {
  it("defines nineteen ordered stages", () => {
    expect(STAGE_DEFINITIONS).toHaveLength(19);
    expect(STAGE_DEFINITIONS.map((item) => item.number)).toEqual(
      Array.from({ length: 19 }, (_, index) => index + 1),
    );
  });

  it("runs all stages and checkpoints them", async () => {
    const store = new MemoryCheckpointStore();
    const result = await runPipeline({ episodeId: "ep_1", stages: allStages(), store });
    expect(result.executed).toHaveLength(19);
    expect(result.skipped).toEqual([]);
    expect(result.adopted[19]?.stage).toBe(19);
    expect(result.adopted[19]?.sawPrevious).toEqual(result.adopted[18]);
  });

  it("is idempotent on re-run", async () => {
    const store = new MemoryCheckpointStore();
    await runPipeline({ episodeId: "ep_1", stages: allStages(), store });
    const second = await runPipeline({ episodeId: "ep_1", stages: allStages(), store });
    expect(second.executed).toEqual([]);
    expect(second.skipped).toHaveLength(19);
  });

  it("marks a changed stage version comparison-only and keeps the adopted output downstream", async () => {
    const store = new MemoryCheckpointStore();
    await runPipeline({ episodeId: "ep_1", stages: allStages(), store });
    const changed = allStages().map((item) => (item.number === 5 ? stage(5, "v2") : item));
    const result = await runPipeline({ episodeId: "ep_1", stages: changed, store });
    expect(result.executed).toEqual([5]);
    expect(result.comparisonOnly).toEqual([5]);
    expect(store.list("ep_1", 5)).toHaveLength(2);
    expect(store.get("ep_1", 5)?.stageVersion).toBe("v1");
  });

  it("resumes from a stage", async () => {
    const store = new MemoryCheckpointStore();
    const result = await runPipeline({
      episodeId: "ep_1",
      stages: allStages(),
      store,
      fromStage: 18,
    });
    expect(result.executed).toEqual([18, 19]);
  });
});

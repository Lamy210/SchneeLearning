import { describe, expect, it } from "vitest";
import { conditionsForSuite, LEARNING_CONDITIONS } from "../../src/eval/learning.js";
import {
  ABLATION_PAIRS,
  allConditionsForSuite,
  assertHarnessGate,
  checkHarnessGate,
  checkTaskConditionCompatibility,
  learningExecutionConfigHash,
  normalizeExecutionConfig,
  parseLearningExecutionConfig,
  resolveCondition,
  resolveConditions,
} from "../../src/eval/learning-harness.js";
import { parseLearningTaskDefinition } from "../../src/eval/learning-task.js";

const SHA = "a".repeat(40);

function baseConfig(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    model: {
      evaluationModel: "test-eval-model",
      generationModel: "test-gen-model",
      temperature: 0,
    },
    tools: {
      enabled: ["search", "read"],
    },
    suite: "mini",
    trials: 3,
    timeoutMs: 30000,
    systemPromptId: "prompt-v1",
    client: "opencode",
    environment: { nodeVersion: "24.11.1" },
    ...overrides,
  };
}

function task(overrides: Record<string, unknown> = {}) {
  return parseLearningTaskDefinition({
    schemaVersion: 1,
    id: "LB-TASK-0001",
    split: "dev",
    repo: { url: "https://example.test/repo.git", initialSha: SHA },
    objective: "Test objective",
    prompt: "Test prompt",
    expected: { result: "Tests pass", tests: ["bun test"] },
    grading: {
      automatic: [{ id: "tests", weight: 1, criteria: "bun test exits 0" }],
      human: [{ id: "quality", weight: 1, criteria: "clean code" }],
    },
    conditions: ["A", "B", "C"],
    ...overrides,
  });
}

function testTask(overrides: Record<string, unknown> = {}) {
  return task({
    id: "LB-TASK-0002",
    split: "test",
    objective: "Different objective",
    prompt: "Different prompt",
    ...overrides,
  });
}

describe("learning execution config", () => {
  it("parses a valid config with all required fields", () => {
    const config = parseLearningExecutionConfig(baseConfig());
    expect(config.model.evaluationModel).toBe("test-eval-model");
    expect(config.model.generationModel).toBe("test-gen-model");
    expect(config.model.temperature).toBe(0);
    expect(config.tools.enabled).toEqual(["read", "search"]);
    expect(config.suite).toBe("mini");
    expect(config.trials).toBe(3);
    expect(config.systemPromptId).toBe("prompt-v1");
    expect(config.client).toBe("opencode");
    expect(config.environment.nodeVersion).toBe("24.11.1");
  });

  it("sorts tool ids for order-independence (F8)", () => {
    const a = parseLearningExecutionConfig(
      baseConfig({ tools: { enabled: ["shell", "read", "search"] } }),
    );
    const b = parseLearningExecutionConfig(
      baseConfig({ tools: { enabled: ["search", "shell", "read"] } }),
    );
    expect(a.tools.enabled).toEqual(b.tools.enabled);
    expect(learningExecutionConfigHash(a)).toBe(learningExecutionConfigHash(b));
  });

  it("deduplicates tool ids for hash stability (F8)", () => {
    const withDup = parseLearningExecutionConfig(
      baseConfig({ tools: { enabled: ["read", "search", "read"] } }),
    );
    const withoutDup = parseLearningExecutionConfig(
      baseConfig({ tools: { enabled: ["read", "search"] } }),
    );
    expect(withDup.tools.enabled).toEqual(withoutDup.tools.enabled);
    expect(learningExecutionConfigHash(withDup)).toBe(learningExecutionConfigHash(withoutDup));
  });

  it("rejects missing required fields including new LB-101 pins", () => {
    expect(() => parseLearningExecutionConfig({})).toThrow();
    expect(() => parseLearningExecutionConfig(baseConfig({ model: undefined }))).toThrow();
    expect(() => parseLearningExecutionConfig(baseConfig({ tools: undefined }))).toThrow();
    expect(() => parseLearningExecutionConfig(baseConfig({ systemPromptId: undefined }))).toThrow();
    expect(() => parseLearningExecutionConfig(baseConfig({ client: undefined }))).toThrow();
    expect(() => parseLearningExecutionConfig(baseConfig({ environment: undefined }))).toThrow();
  });

  it("rejects invalid temperature and seed boundaries", () => {
    expect(() =>
      parseLearningExecutionConfig(
        baseConfig({ model: { ...baseConfig().model, temperature: -1 } }),
      ),
    ).toThrow();
    expect(() =>
      parseLearningExecutionConfig(
        baseConfig({ model: { ...baseConfig().model, temperature: 3 } }),
      ),
    ).toThrow();
    expect(() =>
      parseLearningExecutionConfig(baseConfig({ model: { ...baseConfig().model, seed: -1 } })),
    ).toThrow();
    // temperature at exact boundary 2 is accepted
    expect(
      parseLearningExecutionConfig(baseConfig({ model: { ...baseConfig().model, temperature: 2 } }))
        .model.temperature,
    ).toBe(2);
    // seed 0 with temperature 0 is accepted
    expect(
      parseLearningExecutionConfig(
        baseConfig({ model: { ...baseConfig().model, temperature: 0, seed: 0 } }),
      ).model.seed,
    ).toBe(0);
  });

  it("rejects empty tool list and unknown tools", () => {
    expect(() => parseLearningExecutionConfig(baseConfig({ tools: { enabled: [] } }))).toThrow();
    expect(() =>
      parseLearningExecutionConfig(baseConfig({ tools: { enabled: ["unknown"] } })),
    ).toThrow();
  });

  it("rejects unknown fields at every level", () => {
    expect(() => parseLearningExecutionConfig({ ...baseConfig(), extra: true })).toThrow();
    expect(() =>
      parseLearningExecutionConfig(
        baseConfig({ model: { ...baseConfig().model, extraField: "x" } }),
      ),
    ).toThrow();
  });

  it("accepts optional maxTokens, label, and bunVersion", () => {
    const config = parseLearningExecutionConfig(
      baseConfig({
        model: { ...baseConfig().model, maxTokens: 4096 },
        label: "smoke-run",
        environment: { nodeVersion: "24.11.1", bunVersion: "1.4.2" },
      }),
    );
    expect(config.model.maxTokens).toBe(4096);
    expect(config.label).toBe("smoke-run");
    expect(config.environment.bunVersion).toBe("1.4.2");
  });

  it("produces stable hashes independent of key order", () => {
    const first = parseLearningExecutionConfig(baseConfig());
    const reordered = parseLearningExecutionConfig(
      Object.fromEntries(Object.entries(baseConfig()).reverse()),
    );
    expect(learningExecutionConfigHash(reordered)).toBe(learningExecutionConfigHash(first));
    expect(learningExecutionConfigHash(first)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects trials < 2 (F9)", () => {
    expect(() => parseLearningExecutionConfig(baseConfig({ trials: 1 }))).toThrow();
    expect(() => parseLearningExecutionConfig(baseConfig({ trials: 0 }))).toThrow();
    expect(() => parseLearningExecutionConfig(baseConfig({ trials: -1 }))).toThrow();
    expect(parseLearningExecutionConfig(baseConfig({ trials: 2 })).trials).toBe(2);
  });

  it("validates tool override keys against enabled tools (F3)", () => {
    // Valid: override key is in enabled
    const valid = parseLearningExecutionConfig(
      baseConfig({ tools: { enabled: ["search", "read"], overrides: { search: { limit: 10 } } } }),
    );
    expect(valid.tools.overrides).toEqual({ search: { limit: 10 } });

    // Invalid: override key not in enabled
    expect(() =>
      parseLearningExecutionConfig(
        baseConfig({
          tools: { enabled: ["read"], overrides: { shell: { allowArbitraryCommands: true } } },
        }),
      ),
    ).toThrow(/not in enabled tools/);

    // Invalid: override key is not a known tool id
    expect(() =>
      parseLearningExecutionConfig(
        baseConfig({
          tools: { enabled: ["read"], overrides: { unknownTool: {} } },
        }),
      ),
    ).toThrow();
  });

  it("accepts all valid client ids", () => {
    for (const client of ["claude-code", "opencode", "codex"]) {
      expect(parseLearningExecutionConfig(baseConfig({ client })).client).toBe(client);
    }
    expect(() => parseLearningExecutionConfig(baseConfig({ client: "unknown" }))).toThrow();
  });
});

describe("execution config normalization (F1)", () => {
  it("reports deterministic sampling when temperature is 0 with no warnings", () => {
    const result = normalizeExecutionConfig(baseConfig());
    expect(result.deterministicSampling).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("warns when temperature > 0 without a seed", () => {
    const result = normalizeExecutionConfig(
      baseConfig({ model: { ...baseConfig().model, temperature: 0.7 } }),
    );
    expect(result.deterministicSampling).toBe(false);
    expect(result.warnings.some((w) => w.includes("without an explicit seed"))).toBe(true);
  });

  it("warns when temperature > 0 even with a seed (F1 fix)", () => {
    const result = normalizeExecutionConfig(
      baseConfig({ model: { ...baseConfig().model, temperature: 0.7, seed: 123 } }),
    );
    expect(result.deterministicSampling).toBe(false);
    expect(result.warnings.some((w) => w.includes("non-deterministic even with a seed"))).toBe(
      true,
    );
  });

  it("does not warn when temperature is exactly 0", () => {
    const result = normalizeExecutionConfig(
      baseConfig({ model: { ...baseConfig().model, temperature: 0, seed: 42 } }),
    );
    expect(result.deterministicSampling).toBe(true);
    expect(result.warnings).toEqual([]);
  });
});

describe("condition switching", () => {
  it("resolves all eight conditions with extended flags (F7)", () => {
    for (const condition of LEARNING_CONDITIONS) {
      const selection = resolveCondition(condition.id);
      expect(selection.condition.id).toBe(condition.id);
      expect(selection.suite).toBe(condition.suite);
      expect(selection.requiresSkill).toBe(condition.skill);
      expect(selection.requiresEvolution).toBe(condition.evolution);
      expect(selection.approval).toBe(condition.approval);
    }
    // Specific capability flags
    expect(resolveCondition("G1").requiresBilingualSearch).toBe(true);
    expect(resolveCondition("G2").requiresBilingualSearch).toBe(true);
    expect(resolveCondition("G2").requiresCrossClientSharing).toBe(true);
    expect(resolveCondition("F").requiresBilingualSearch).toBe(false);
    expect(resolveCondition("A").requiresP1Features).toBe(false);
    expect(resolveCondition("D").requiresP1Features).toBe(true);
  });

  it("throws on unknown condition id", () => {
    expect(() => resolveCondition("Z" as never)).toThrow(/unknown learning condition/);
  });

  it("filters conditions by suite and sorts output", () => {
    const mini = resolveConditions(["C", "A", "B"], "mini");
    expect(mini).toHaveLength(3);
    expect(mini.map((s) => s.condition.id)).toEqual(["A", "B", "C"]);

    const full = resolveConditions(["G2", "A", "D"], "full");
    expect(full).toHaveLength(3);
    expect(full.map((s) => s.condition.id)).toEqual(["A", "D", "G2"]);
  });

  it("rejects full-suite conditions in mini suite", () => {
    expect(() => resolveConditions(["D"], "mini")).toThrow(/not available in suite "mini"/);
    expect(() => resolveConditions(["G2"], "mini")).toThrow(/not available in suite "mini"/);
  });

  it("rejects empty condition lists (F6)", () => {
    expect(() => resolveConditions([], "mini")).toThrow(/must not be empty/);
  });

  it("rejects duplicate condition ids (F6)", () => {
    expect(() => resolveConditions(["A", "A", "B"], "mini")).toThrow(/duplicate condition id: A/);
  });

  it("lists all conditions for a suite", () => {
    const miniAll = allConditionsForSuite("mini");
    expect(miniAll.map((s) => s.condition.id)).toEqual(conditionsForSuite("mini"));

    const fullAll = allConditionsForSuite("full");
    expect(fullAll.map((s) => s.condition.id)).toEqual(conditionsForSuite("full"));
    expect(fullAll.length).toBe(8);
  });

  it("defines ablation pairs for single-factor isolation (F7)", () => {
    expect(ABLATION_PAIRS.length).toBeGreaterThan(0);
    for (const [a, b] of ABLATION_PAIRS) {
      expect(resolveCondition(a)).toBeDefined();
      expect(resolveCondition(b)).toBeDefined();
    }
  });
});

describe("task-condition compatibility (F4)", () => {
  it("returns empty problems when all tasks support all conditions", () => {
    const problems = checkTaskConditionCompatibility([task(), testTask()], ["A", "B", "C"]);
    expect(problems).toEqual([]);
  });

  it("reports tasks that do not support a requested condition", () => {
    const limitedTask = task({ conditions: ["A"] });
    const problems = checkTaskConditionCompatibility([limitedTask, testTask()], ["A", "B"]);
    expect(problems).toContain("task LB-TASK-0001 does not support condition B");
  });
});

describe("harness pre-run gate", () => {
  it("passes with valid config and clean split", () => {
    const result = assertHarnessGate(baseConfig(), {
      tasks: [task(), testTask()],
    });
    expect(result.config.suite).toBe("mini");
    expect(result.deterministicSampling).toBe(true);
    expect(result.conditions.map((s) => s.condition.id)).toEqual(["A", "B", "C"]);
    expect(result.splitReport.problems).toEqual([]);
    expect(result.configHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("throws on dirty split", () => {
    expect(() => assertHarnessGate(baseConfig(), { tasks: [task()] })).toThrow(/no test tasks/);
  });

  it("throws on invalid config", () => {
    expect(() => assertHarnessGate({}, { tasks: [task(), testTask()] })).toThrow();
  });

  it("respects explicit condition override", () => {
    const result = assertHarnessGate(baseConfig({ suite: "full" }), {
      tasks: [task({ conditions: ["A", "D"] }), testTask({ conditions: ["A", "D"] })],
      conditionIds: ["A", "D"],
    });
    expect(result.conditions.map((s) => s.condition.id)).toEqual(["A", "D"]);
  });

  it("forces requireBothSplits=true regardless of caller input (F2)", () => {
    // Even if the caller tries to pass requireBothSplits: false, the gate forces true.
    expect(() =>
      assertHarnessGate(baseConfig(), {
        tasks: [task()],
        leakage: { requireBothSplits: false } as never,
      }),
    ).toThrow(/no test tasks/);
  });

  it("rejects conditions not supported by all tasks (F4)", () => {
    expect(() =>
      assertHarnessGate(baseConfig(), {
        tasks: [task({ conditions: ["A"] }), testTask({ conditions: ["A", "B", "C"] })],
        conditionIds: ["A", "B"],
      }),
    ).toThrow(/task-condition mismatch/);
  });

  it("rejects empty condition override (F6)", () => {
    expect(() =>
      assertHarnessGate(baseConfig(), {
        tasks: [task(), testTask()],
        conditionIds: [],
      }),
    ).toThrow(/must not be empty/);
  });

  it("rejects duplicate condition override (F6)", () => {
    expect(() =>
      assertHarnessGate(baseConfig(), {
        tasks: [task(), testTask()],
        conditionIds: ["A", "A", "B"],
      }),
    ).toThrow(/duplicate condition id/);
  });

  it("propagates leakage detection through the gate", () => {
    expect(() =>
      assertHarnessGate(baseConfig(), {
        tasks: [task(), testTask()],
        leakage: { trainingData: ["Test objective"] },
      }),
    ).toThrow(/training data/);
  });
});

describe("checkHarnessGate (non-throwing)", () => {
  it("returns structured problems on config failure (F10)", () => {
    const bad = checkHarnessGate({}, { tasks: [task(), testTask()] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.problems.length).toBeGreaterThan(0);
      // Should contain path-based messages from ZodError
      expect(bad.problems.some((p) => p.includes(":"))).toBe(true);
    }
  });

  it("returns result on success", () => {
    const good = checkHarnessGate(baseConfig(), {
      tasks: [task(), testTask()],
    });
    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.result.conditions).toHaveLength(3);
      expect(good.result.deterministicSampling).toBe(true);
    }
  });

  it("collects split problems alongside config problems", () => {
    const result = checkHarnessGate(baseConfig(), { tasks: [task()] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.some((p) => p.includes("no test tasks"))).toBe(true);
    }
  });

  it("collects condition mismatch problems", () => {
    const result = checkHarnessGate(baseConfig(), {
      tasks: [task({ conditions: ["A"] }), testTask({ conditions: ["A", "B", "C"] })],
      conditionIds: ["A", "B"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.some((p) => p.includes("does not support condition"))).toBe(true);
    }
  });
});

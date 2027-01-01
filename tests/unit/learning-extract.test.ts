import { describe, expect, it } from "vitest";
import { extractSignals, type SignalEvent } from "../../src/learning/extract.js";

const event = (id: string, type: string, payload: Record<string, unknown> = {}): SignalEvent => ({
  id,
  type,
  trust: "T1",
  payload: { id, ...payload },
});

describe("signal extraction", () => {
  it("finds explicit corrections", () => {
    const signals = extractSignals([
      event("e1", "prompt.submitted", { text: "今後は実DBを使ってください" }),
      event("e2", "user.correction", { text: "やめて" }),
    ]);
    const correction = signals.find((signal) => signal.kind === "explicit-correction");
    expect(correction?.eventIds).toEqual(["e1", "e2"]);
    expect(correction?.strength).toBeGreaterThan(0.5);
  });

  it("does not treat ordinary prompts as corrections", () => {
    expect(
      extractSignals([event("e1", "prompt.submitted", { text: "この関数を説明して" })]),
    ).toEqual([]);
  });

  it("detects recurring diagnostics", () => {
    const signals = extractSignals([
      event("e1", "lint.diagnostic", { ruleId: "noExplicitAny" }),
      event("e2", "lint.diagnostic", { ruleId: "noExplicitAny" }),
      event("e3", "lint.diagnostic", { ruleId: "noExplicitAny" }),
    ]);
    expect(signals.find((signal) => signal.kind === "recurrence")?.eventIds).toHaveLength(3);
  });

  it("detects fail-then-pass per file", () => {
    const signals = extractSignals([
      event("e1", "test.result", { file: "src/a.ts", status: "failed" }),
      event("e2", "test.result", { file: "src/a.ts", status: "passed" }),
    ]);
    expect(signals.find((signal) => signal.kind === "fail-then-pass")?.eventIds).toEqual(["e2"]);
  });

  it("detects reverts and reviews", () => {
    const signals = extractSignals([
      event("e1", "git.commit", { text: 'Revert "cache change"' }),
      event("e2", "review.comment", { text: "ここは直して" }),
    ]);
    expect(signals.map((signal) => signal.kind)).toEqual(["revert", "review"]);
  });

  it("detects design decisions from explicit events and prompt keywords", () => {
    const signals = extractSignals([
      event("e1", "design.decision", { text: "SQLite を採用する" }),
      event("e2", "prompt.submitted", { text: "ADR-0005 に基づくアーキテクチャ選定" }),
    ]);
    const decision = signals.find((signal) => signal.kind === "design-decision");
    expect(decision).toBeDefined();
    expect(decision!.eventIds).toEqual(["e1", "e2"]);
    expect(decision!.strength).toBeGreaterThanOrEqual(0.6);
  });

  it("detects skill failures from skill.failed and tool.failed with skillId", () => {
    const signals = extractSignals([
      event("e1", "skill.failed", { text: "skill execution error" }),
      event("e2", "tool.failed", { skillId: "sk_test_001", text: "tool error" }),
      event("e3", "tool.failed", { text: "non-skill tool failure" }),
    ]);
    const skillFail = signals.find((signal) => signal.kind === "skill-failure");
    expect(skillFail).toBeDefined();
    // e1 (skill.failed) and e2 (tool.failed + skillId) match; e3 does not
    expect(skillFail!.eventIds).toEqual(["e1", "e2"]);
    expect(skillFail!.reason).toContain("2 件のSkill失敗");
  });
});

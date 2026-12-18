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
});

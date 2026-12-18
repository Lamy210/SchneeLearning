import { describe, expect, it } from "vitest";
import {
  type CauseAnalysis,
  capConfidence,
  classifyFailure,
  independentEvidenceCount,
  supportsApproval,
  validateCauseAnalysis,
} from "../../src/learning/cause.js";
import { assessRisk, decideSkillRequired } from "../../src/learning/risk.js";

const analysis = (overrides: Partial<CauseAnalysis> = {}): CauseAnalysis => ({
  category: "tool",
  categoryConfidence: 0.9,
  uncertain: false,
  claims: [
    {
      kind: "fact",
      text: "the tool exited with code 1",
      evidence: [{ source: "event", id: "e1", sourceGroup: "tool-run" }],
    },
  ],
  ...overrides,
});

describe("cause analysis", () => {
  it("classifies failures and flags uncertainty", () => {
    expect(classifyFailure({ environmentFlaky: true })).toEqual({
      category: "environment",
      uncertain: true,
    });
    expect(classifyFailure({ toolFailure: true }).category).toBe("tool");
    expect(classifyFailure({}).category).toBe("unknown");
  });

  it("requires evidence for facts and basis for inferences", () => {
    const problems = validateCauseAnalysis(
      analysis({
        claims: [
          { kind: "fact", text: "x", evidence: [] },
          { kind: "inference", text: "y", basis: "", confidence: 2 },
        ],
      }),
    );
    expect(problems.length).toBeGreaterThanOrEqual(3);
  });

  it("does not allow inference-only analyses to support approval", () => {
    const inferenceOnly = analysis({
      claims: [{ kind: "inference", text: "likely the cache", basis: "timing", confidence: 0.6 }],
    });
    expect(supportsApproval(inferenceOnly)).toBe(false);
    expect(supportsApproval(analysis())).toBe(true);
  });

  it("counts copied evidence once", () => {
    const copied = analysis({
      claims: [
        {
          kind: "fact",
          text: "prompt says X",
          evidence: [{ source: "event", id: "e1", sourceGroup: "prompt" }],
        },
        {
          kind: "fact",
          text: "review repeats X",
          evidence: [{ source: "event", id: "e2", sourceGroup: "prompt" }],
        },
        {
          kind: "fact",
          text: "test confirms X",
          evidence: [{ source: "test", id: "t1", sourceGroup: "test-run" }],
        },
      ],
    });
    expect(independentEvidenceCount(copied)).toBe(2);
  });

  it("never amplifies confidence above the origin", () => {
    expect(capConfidence(0.9, 0.6)).toBe(0.6);
    expect(capConfidence(0.4, 0.6)).toBe(0.4);
  });
});

describe("risk assessment", () => {
  const base = {
    basis: "fact" as const,
    scope: "component" as const,
    impactKnown: true,
  };

  it("allows R0 only for deterministic, local, non-executable evidence", () => {
    const assessment = assessRisk(base);
    expect(assessment.risk).toBe("R0");
    expect(assessment.independentCheckRequired).toBe(true);
    expect(assessment.autoApprovable).toBe(true);
  });

  it("defaults to R2 when the impact is unknown", () => {
    expect(assessRisk({ ...base, impactKnown: false }).risk).toBe("R2");
  });

  it("makes executable content at least R2", () => {
    const assessment = assessRisk({ ...base, hasExecutableContent: true, isSkill: true });
    expect(assessment.risk).toBe("R2");
    expect(assessment.autoApprovable).toBe(false);
  });

  it("never gives R0 to skills, constraints, external or inference-only bases", () => {
    expect(assessRisk({ ...base, isSkill: true }).risk).toBe("R1");
    expect(assessRisk({ ...base, isConstraint: true }).risk).toBe("R1");
    expect(assessRisk({ ...base, origin: "external" }).risk).toBe("R1");
    expect(assessRisk({ ...base, basis: "inference" }).risk).toBe("R1");
  });

  it("treats repository and organization scope as R2", () => {
    expect(assessRisk({ ...base, scope: "repository" }).risk).toBe("R2");
    expect(assessRisk({ ...base, scope: "organization" }).risk).toBe("R2");
  });

  it("does not auto-approve unresolved contradictions", () => {
    const assessment = assessRisk({ ...base, hasUnresolvedContradiction: true });
    expect(assessment.autoApprovable).toBe(false);
  });
});

describe("skill decision", () => {
  it("requires a clear trigger, reuse and a multi-step procedure", () => {
    expect(
      decideSkillRequired({
        hasClearTrigger: true,
        reusable: true,
        executableProcedure: true,
        stepCount: 3,
      }).skillRequired,
    ).toBe(true);
  });

  it("rejects a single-step fact", () => {
    const decision = decideSkillRequired({
      hasClearTrigger: true,
      reusable: true,
      executableProcedure: true,
      stepCount: 1,
    });
    expect(decision.skillRequired).toBe(false);
    expect(decision.reason).toContain("single-step");
  });
});

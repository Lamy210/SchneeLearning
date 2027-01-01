import { describe, expect, it } from "vitest";
import { type DispositionHistoryEntry, recordDisposition } from "../../src/learning/disposition.js";
import type { LearningCandidate } from "../../src/shared/schemas.js";

const FIXED_NOW = "2027-01-02T00:00:00.000Z";
const fixedNow = () => new Date(FIXED_NOW);

function makeCandidate(overrides: Partial<LearningCandidate> = {}): LearningCandidate {
  return {
    schemaVersion: 1,
    id: "cd_00000000000000000000000001",
    episodeId: "ep_00000000000000000000000001",
    proposedKind: "lesson",
    scope: { level: "repository", orgId: "TestOrg", repoId: "TestRepo" },
    generatedBy: { principalId: "pr_test" },
    title: "Test candidate",
    statement: "Test statement",
    evidence: [{ type: "event", id: "ev_00000000000000000000000001" }],
    facts: [],
    inferences: [],
    hypotheses: [],
    risk: "R1",
    riskReasons: [],
    disposition: "new",
    relatedKnowledge: [],
    mergedFrom: [],
    contradictions: [],
    skillRequired: false,
    pipelineVersion: "1.0.0",
    contentHash: "a".repeat(64),
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  } as LearningCandidate;
}

describe("recordDisposition (LEARN-089)", () => {
  it("sets initial disposition and creates history entry", () => {
    const candidate = makeCandidate({ disposition: "new" });
    const updated = recordDisposition(candidate, "created", {
      reason: "passed review",
      actor: "pr_reviewer",
      now: fixedNow,
    });

    expect(updated.disposition).toBe("created");
    expect(updated.dispositionReason).toBe("passed review");
    expect(updated.updatedAt).toBe(FIXED_NOW);

    const history = (updated.extensions as Record<string, unknown>)
      .dispositionHistory as DispositionHistoryEntry[];
    expect(history).toHaveLength(1);
    expect(history[0]!.disposition).toBe("created");
    expect(history[0]!.previousDisposition).toBe("new");
    expect(history[0]!.reason).toBe("passed review");
    expect(history[0]!.actor).toBe("pr_reviewer");
    expect(history[0]!.changedAt).toBe(FIXED_NOW);
  });

  it("appends to history without deleting prior entries", () => {
    const candidate = makeCandidate({ disposition: "new" });

    // First transition: new → created
    const first = recordDisposition(candidate, "created", {
      reason: "initial approval",
      now: () => new Date("2027-01-02T00:00:00.000Z"),
    });

    // Second transition: created → held
    const second = recordDisposition(first, "held", {
      reason: "contradiction found",
      actor: "pr_analyst",
      now: () => new Date("2027-01-03T00:00:00.000Z"),
    });

    const history = (second.extensions as Record<string, unknown>)
      .dispositionHistory as DispositionHistoryEntry[];
    expect(history).toHaveLength(2);

    // First entry preserved
    expect(history[0]!.disposition).toBe("created");
    expect(history[0]!.reason).toBe("initial approval");

    // Second entry appended
    expect(history[1]!.disposition).toBe("held");
    expect(history[1]!.previousDisposition).toBe("created");
    expect(history[1]!.reason).toBe("contradiction found");
    expect(history[1]!.actor).toBe("pr_analyst");

    // Current state reflects latest
    expect(second.disposition).toBe("held");
    expect(second.dispositionReason).toBe("contradiction found");
  });

  it("preserves existing extensions when adding history", () => {
    const candidate = makeCandidate({
      extensions: { customField: "value" },
    });

    const updated = recordDisposition(candidate, "rejected", {
      reason: "insufficient evidence",
      now: fixedNow,
    });

    expect((updated.extensions as Record<string, unknown>).customField).toBe("value");
    const history = (updated.extensions as Record<string, unknown>)
      .dispositionHistory as DispositionHistoryEntry[];
    expect(history).toHaveLength(1);
  });

  it("does not mutate the original candidate", () => {
    const candidate = makeCandidate({ disposition: "new" });
    const originalDisposition = candidate.disposition;

    recordDisposition(candidate, "created", { now: fixedNow });

    expect(candidate.disposition).toBe(originalDisposition);
    expect(candidate.extensions).toBeUndefined();
  });
});

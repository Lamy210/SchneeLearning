import { describe, expect, it } from "vitest";
import {
  checkUpdatePriority,
  countDistinctSourceGroups,
  isAiGeneratedCitation,
} from "../../src/learning/evidence.js";

describe("countDistinctSourceGroups (LEARN-091)", () => {
  it("counts distinct source groups", () => {
    const refs = [{ sourceGroup: "a" }, { sourceGroup: "b" }, { sourceGroup: "a" }];
    expect(countDistinctSourceGroups(refs)).toBe(2);
  });

  it("counts refs without sourceGroup as independent", () => {
    const refs = [{ sourceGroup: "a" }, { sourceGroup: undefined }, { sourceGroup: undefined }];
    // 1 named group + 2 anonymous = 3
    expect(countDistinctSourceGroups(refs)).toBe(3);
  });

  it("returns 0 for empty input", () => {
    expect(countDistinctSourceGroups([])).toBe(0);
  });

  it("handles all-same source group", () => {
    const refs = [{ sourceGroup: "x" }, { sourceGroup: "x" }, { sourceGroup: "x" }];
    expect(countDistinctSourceGroups(refs)).toBe(1);
  });
});

describe("isAiGeneratedCitation (LEARN-092)", () => {
  it("detects skill-type evidence as AI-generated", () => {
    expect(isAiGeneratedCitation({ type: "skill", id: "sk_abc" })).toBe(true);
  });

  it("detects knowledge record ids", () => {
    expect(isAiGeneratedCitation({ type: "event", id: "kn_00000000000000000000000001" })).toBe(
      true,
    );
  });

  it("detects candidate ids", () => {
    expect(isAiGeneratedCitation({ type: "event", id: "cd_lesson_ev1" })).toBe(true);
  });

  it("returns false for human-origin events", () => {
    expect(isAiGeneratedCitation({ type: "event", id: "ev_abc123" })).toBe(false);
  });

  it("returns false for test evidence", () => {
    expect(isAiGeneratedCitation({ type: "test", id: "test-42" })).toBe(false);
  });
});

describe("checkUpdatePriority (LEARN-094)", () => {
  const existing = [
    { id: "kn_001", statement: "Always use strict mode", normalizedText: "always use strict mode" },
    { id: "kn_002", statement: "Prefer const over let", normalizedText: "prefer const over let" },
  ];

  it("returns update for exact normalized match", () => {
    const result = checkUpdatePriority("Always use strict mode", existing);
    expect(result.action).toBe("update");
    expect(result.targetId).toBe("kn_001");
  });

  it("returns update for case-insensitive match", () => {
    const result = checkUpdatePriority("ALWAYS USE STRICT MODE", existing);
    expect(result.action).toBe("update");
    expect(result.targetId).toBe("kn_001");
  });

  it("returns merge for substring containment", () => {
    const result = checkUpdatePriority("Always use strict mode in TypeScript files", existing);
    expect(result.action).toBe("merge");
    expect(result.targetId).toBe("kn_001");
  });

  it("returns merge when existing contains candidate", () => {
    const result = checkUpdatePriority("use strict", existing);
    // "use strict" is contained in "always use strict mode"
    expect(result.action).toBe("merge");
    expect(result.targetId).toBe("kn_001");
  });

  it("returns empty for unrelated statement", () => {
    const result = checkUpdatePriority("Never mutate state directly", existing);
    expect(result.action).toBeUndefined();
    expect(result.targetId).toBeUndefined();
  });

  it("returns empty for empty candidate", () => {
    const result = checkUpdatePriority("", existing);
    expect(result.action).toBeUndefined();
  });

  it("handles records without normalizedText", () => {
    const raw = [{ id: "kn_003", statement: "Raw statement here" }];
    const result = checkUpdatePriority("raw statement here", raw);
    expect(result.action).toBe("update");
    expect(result.targetId).toBe("kn_003");
  });
});

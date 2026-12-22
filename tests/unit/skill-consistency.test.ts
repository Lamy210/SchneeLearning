import { describe, expect, it } from "vitest";
import { checkSkillConsistency, type SkillGraphNode } from "../../src/skill/consistency.js";

function node(id: string, overrides: Partial<Omit<SkillGraphNode, "id">> = {}): SkillGraphNode {
  return { id, lineageId: `lin_${id}`, name: id, requires: [], conflictsWith: [], ...overrides };
}

describe("skill consistency", () => {
  it("accepts a clean set", () => {
    const issues = checkSkillConsistency({
      records: [
        node("sk_a", { requires: ["lin_sk_b"] }),
        node("sk_b"),
        node("sk_c", { conflictsWith: ["sk_missing"] }),
      ],
    });
    expect(issues).toEqual([]);
  });

  it("resolves requires by lineage id, not skill id", () => {
    const issues = checkSkillConsistency({ records: [node("sk_a", { requires: ["sk_b"] })] });
    expect(issues).toEqual([
      expect.objectContaining({ kind: "missing-dependency", ids: ["lin_sk_a", "sk_b"] }),
    ]);
  });

  it("does not report a cycle for a diamond", () => {
    const issues = checkSkillConsistency({
      records: [
        node("sk_a", { requires: ["lin_sk_b", "lin_sk_c"] }),
        node("sk_b", { requires: ["lin_sk_d"] }),
        node("sk_c", { requires: ["lin_sk_d"] }),
        node("sk_d"),
      ],
    });
    expect(issues).toEqual([]);
  });

  it("reports duplicate names only across lineages", () => {
    const across = checkSkillConsistency({
      records: [node("sk_a", { name: "pdf" }), node("sk_b", { name: "pdf" })],
    });
    expect(across.map((issue) => issue.kind)).toEqual(["duplicate-name"]);

    const sameLineage = checkSkillConsistency({
      records: [
        node("sk_a", { name: "pdf", lineageId: "lin_x" }),
        node("sk_b", { name: "pdf", lineageId: "lin_x" }),
      ],
    });
    expect(sameLineage.map((issue) => issue.kind)).toEqual(["duplicate-lineage"]);
  });

  it("reports one-sided conflicts once per pair and self-conflicts", () => {
    const issues = checkSkillConsistency({
      records: [node("sk_a"), node("sk_b", { conflictsWith: ["sk_a", "sk_b", "sk_a"] })],
    });
    expect(issues).toEqual([
      expect.objectContaining({ kind: "conflict", ids: ["sk_a", "sk_b"] }),
      expect.objectContaining({
        kind: "conflict",
        ids: ["sk_b"],
        detail: "sk_b conflicts with itself",
      }),
    ]);
  });

  it("reports each requires cycle once and dedupes repeated edges", () => {
    const issues = checkSkillConsistency({
      records: [
        node("sk_a", { requires: ["lin_sk_b", "lin_sk_b"] }),
        node("sk_b", { requires: ["lin_sk_c"] }),
        node("sk_c", { requires: ["lin_sk_a"] }),
        node("sk_self", { requires: ["lin_sk_self"] }),
      ],
    });
    const cycles = issues.filter((issue) => issue.kind === "dependency-cycle");
    expect(cycles.map((issue) => issue.ids)).toEqual([
      ["lin_sk_a", "lin_sk_b", "lin_sk_c"],
      ["lin_sk_self"],
    ]);
  });

  it("reports cycles that share nodes", () => {
    const issues = checkSkillConsistency({
      records: [
        node("sk_a", { requires: ["lin_sk_b"] }),
        node("sk_b", { requires: ["lin_sk_c", "lin_sk_d"] }),
        node("sk_c", { requires: ["lin_sk_a"] }),
        node("sk_d", { requires: ["lin_sk_b"] }),
      ],
    });
    expect(
      issues.filter((issue) => issue.kind === "dependency-cycle").map((issue) => issue.ids),
    ).toEqual([
      ["lin_sk_a", "lin_sk_b", "lin_sk_c"],
      ["lin_sk_b", "lin_sk_d"],
    ]);
  });

  it("handles a very long requires chain without overflowing the stack", () => {
    const length = 10_000;
    const records = Array.from({ length: length + 1 }, (_, index) =>
      node(`sk_${index}`, index < length ? { requires: [`lin_sk_${index + 1}`] } : {}),
    );
    expect(checkSkillConsistency({ records })).toEqual([]);
  });

  it("is independent of input order", () => {
    const records = [
      node("sk_a", { requires: ["lin_sk_b"] }),
      node("sk_b", { requires: ["lin_sk_a"], conflictsWith: ["sk_a"] }),
    ];
    expect(checkSkillConsistency({ records })).toEqual(
      checkSkillConsistency({ records: [...records].reverse() }),
    );
  });
});

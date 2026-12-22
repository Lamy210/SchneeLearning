import { describe, expect, it } from "vitest";
import { checkSkillConsistency, type SkillGraphNode } from "../../src/skill/consistency.js";

function node(id: string, overrides: Partial<Omit<SkillGraphNode, "id">> = {}): SkillGraphNode {
  return { id, name: id, requires: [], conflictsWith: [], ...overrides };
}

describe("skill consistency", () => {
  it("accepts a clean set", () => {
    const issues = checkSkillConsistency({
      records: [
        node("sk_a", { requires: ["sk_b"] }),
        node("sk_b"),
        node("sk_c", { conflictsWith: ["sk_missing"] }),
      ],
    });
    expect(issues).toEqual([]);
  });

  it("reports duplicate names across lineages", () => {
    const issues = checkSkillConsistency({
      records: [node("sk_a", { name: "pdf" }), node("sk_b", { name: "pdf" }), node("sk_c")],
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "duplicate-name", ids: ["sk_a", "sk_b"] });
  });

  it("reports missing dependencies and declared conflicts once per pair", () => {
    const issues = checkSkillConsistency({
      records: [
        node("sk_a", { requires: ["sk_missing"], conflictsWith: ["sk_b"] }),
        node("sk_b", { conflictsWith: ["sk_a"] }),
      ],
    });
    expect(issues.filter((issue) => issue.kind === "missing-dependency")).toHaveLength(1);
    expect(issues.filter((issue) => issue.kind === "conflict")).toEqual([
      expect.objectContaining({ kind: "conflict", ids: ["sk_a", "sk_b"] }),
    ]);
  });

  it("reports each requires cycle once", () => {
    const issues = checkSkillConsistency({
      records: [
        node("sk_a", { requires: ["sk_b"] }),
        node("sk_b", { requires: ["sk_c"] }),
        node("sk_c", { requires: ["sk_a"] }),
        node("sk_self", { requires: ["sk_self"] }),
      ],
    });
    const cycles = issues.filter((issue) => issue.kind === "dependency-cycle");
    expect(cycles).toHaveLength(2);
    expect(cycles.map((issue) => issue.ids).sort()).toEqual([
      ["sk_a", "sk_b", "sk_c"],
      ["sk_self"],
    ]);
  });

  it("does not follow dependencies outside the set", () => {
    const issues = checkSkillConsistency({
      records: [node("sk_a", { requires: ["sk_b"] })],
    });
    expect(issues.map((issue) => issue.kind)).toEqual(["missing-dependency"]);
  });
});

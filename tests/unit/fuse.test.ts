import { describe, expect, it } from "vitest";
import { reciprocalRankFusion } from "../../src/retrieval/fuse.js";

describe("reciprocalRankFusion", () => {
  it("fuses by rank, not by raw score", () => {
    const scores = reciprocalRankFusion(
      [
        { arm: "bm25", ids: ["a", "b"] },
        { arm: "trigram", ids: ["b", "a"] },
      ],
      { bm25: 1, trigram: 0.5 },
    );
    expect(scores.get("a")).toBeCloseTo(1 / 61 + 0.5 / 62);
    expect(scores.get("b")).toBeCloseTo(1 / 62 + 0.5 / 61);
    expect(scores.get("a") ?? 0).toBeGreaterThan(scores.get("b") ?? 0);
  });

  it("keeps a single list's order", () => {
    const scores = reciprocalRankFusion([{ arm: "bm25", ids: ["x", "y", "z"] }], { bm25: 1 });
    expect([...scores.keys()]).toEqual(["x", "y", "z"]);
  });

  it("is empty for no lists", () => {
    expect(reciprocalRankFusion([], {}).size).toBe(0);
  });
});

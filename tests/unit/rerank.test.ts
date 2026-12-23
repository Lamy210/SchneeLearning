import { describe, expect, it } from "vitest";
import { mmrSelect, rerankIds, textSimilarity } from "../../src/retrieval/rerank.js";

const titles = new Map([
  ["d1", "cache"],
  ["d2", "cache invalidation"],
  ["d3", "unrelated"],
]);

describe("heuristic reranking (RET-008)", () => {
  it("puts exact matches first, then title matches, keeping the input order otherwise", () => {
    expect(
      rerankIds(["d1", "d2", "d3"], new Set(["cache"]), { titles, exactIds: new Set() }),
    ).toEqual(["d1", "d2", "d3"]);
    expect(
      rerankIds(["d1", "d2", "d3"], new Set(["cache"]), { titles, exactIds: new Set(["d3"]) }),
    ).toEqual(["d3", "d1", "d2"]);
  });

  it("penalizes unverified documents and rewards freshness", () => {
    const reranked = rerankIds(["d1", "d2", "d3"], new Set(["cache"]), {
      titles,
      exactIds: new Set(),
      unverified: new Set(["d1"]),
    });
    expect(reranked[0]).toBe("d2");
    expect(reranked.indexOf("d1")).toBeGreaterThan(reranked.indexOf("d2"));
    const fresh = rerankIds(["d3", "d1"], new Set(), {
      titles,
      exactIds: new Set(),
      freshness: new Map([
        ["d1", 0.2],
        ["d3", 0.9],
      ]),
    });
    expect(fresh[0]).toBe("d3");
  });

  it("ignores single-character terms and unknown evidence", () => {
    expect(rerankIds(["d1", "d2"], new Set(["c"]), { titles, exactIds: new Set() })).toEqual([
      "d1",
      "d2",
    ]);
  });
});

describe("MMR diversification (RET-008)", () => {
  const candidates = [
    { id: "a", relevance: 1, text: "cache invalidation range" },
    { id: "b", relevance: 1, text: "cache invalidation range" },
    { id: "c", relevance: 0.8, text: "token budget packing" },
  ];

  it("demotes near-duplicates below a diverse result", () => {
    expect(mmrSelect(candidates)).toEqual(["a", "c", "b"]);
  });

  it("is pure relevance at lambda 1 and honours k", () => {
    expect(mmrSelect(candidates, { lambda: 1 })).toEqual(["a", "b", "c"]);
    expect(mmrSelect(candidates, { k: 2 })).toEqual(["a", "c"]);
  });

  it("supports a custom similarity and measures text overlap", () => {
    expect(mmrSelect(candidates, { similarity: () => 0 })).toEqual(["a", "b", "c"]);
    const [first, second, third] = candidates;
    if (!first || !second || !third) throw new Error("fixture");
    expect(textSimilarity(first, second)).toBe(1);
    expect(textSimilarity(first, third)).toBe(0);
    expect(
      textSimilarity({ id: "x", relevance: 0, text: "" }, { id: "y", relevance: 0, text: "" }),
    ).toBe(0);
  });
});

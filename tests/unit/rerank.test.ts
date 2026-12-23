import { describe, expect, it } from "vitest";
import { mmrRelevance, mmrSelect, rerankIds, textSimilarity } from "../../src/retrieval/rerank.js";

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

    // Without the evidence d1 wins by input order, so each signal is required
    // to flip it.
    expect(rerankIds(["d1", "d3"], new Set(), { titles, exactIds: new Set() })[0]).toBe("d1");
    for (const evidence of [
      {
        freshness: new Map([
          ["d1", 0.2],
          ["d3", 0.9],
        ]),
      },
      {
        skillSuccessRate: new Map([
          ["d1", 0.1],
          ["d3", 0.8],
        ]),
      },
      { scopeDistance: new Map([["d1", 1]]) },
    ]) {
      expect(
        rerankIds(["d1", "d3"], new Set(), { titles, exactIds: new Set(), ...evidence })[0],
      ).toBe("d3");
    }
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
    expect(mmrSelect(candidates, { k: 99 })).toHaveLength(3);
    expect(mmrSelect([])).toEqual([]);
    // Non-finite options fall back to the defaults instead of disabling MMR.
    expect(mmrSelect(candidates, { lambda: Number.NaN })).toEqual(["a", "c", "b"]);
    expect(mmrSelect(candidates, { k: Number.NaN })).toHaveLength(3);
  });

  it("supports a custom similarity and measures text overlap", () => {
    expect(mmrSelect(candidates, { similarity: () => 0 })).toEqual(["a", "b", "c"]);
    const [first, second, third] = candidates;
    if (!first || !second || !third) throw new Error("fixture");
    expect(textSimilarity(first, second)).toBe(1);
    expect(textSimilarity(first, third)).toBe(0);
    // Japanese titles are segmented, not treated as one opaque token.
    expect(
      textSimilarity(
        { id: "ja1", relevance: 0, text: "キャッシュの無効化範囲" },
        { id: "ja2", relevance: 0, text: "キャッシュのバージョン管理" },
      ),
    ).toBeGreaterThan(0);
    expect(
      textSimilarity({ id: "x", relevance: 0, text: "" }, { id: "y", relevance: 0, text: "" }),
    ).toBe(0);
  });
});

describe("MMR relevance", () => {
  it("normalizes RRF scores to 0..1 and pins exact matches", () => {
    const relevance = new Map([
      ["a", 0],
      ["b", 2],
      ["c", 4],
    ]);
    const normalized = mmrRelevance(["a", "b", "c"], relevance, new Set());
    expect([...normalized.values()]).toEqual([0, 0.5, 1]);
    // A single candidate normalizes to 1 instead of dividing by zero.
    expect(mmrRelevance(["a"], new Map([["a", 0.01]]), new Set()).get("a")).toBe(1);
    // Exact matches keep the top tier even with a low fused score.
    expect(mmrRelevance(["a", "c"], relevance, new Set(["a"])).get("a")).toBe(1);
  });
});

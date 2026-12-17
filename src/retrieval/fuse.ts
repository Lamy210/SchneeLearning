export interface RankedList {
  arm: string;
  ids: string[];
}

/** Weighted Reciprocal Rank Fusion: sum(w_arm / (k + rank)). Raw scores are never added. */
export function reciprocalRankFusion(
  lists: readonly RankedList[],
  weights: Readonly<Record<string, number>>,
  k = 60,
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    const weight = weights[list.arm] ?? 1;
    list.ids.forEach((id, index) => {
      scores.set(id, (scores.get(id) ?? 0) + weight / (k + index + 1));
    });
  }
  return scores;
}

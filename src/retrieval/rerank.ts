import { segmentJapanese, tokenizeWords } from "./text.js";

/** Evidence the deterministic reranker may use; absent evidence contributes 0. */
export interface RerankEvidence {
  /** Document titles by id (used for the title-match signal). */
  titles: ReadonlyMap<string, string>;
  /** Ids returned by the exact-match arm. */
  exactIds: ReadonlySet<string>;
  /** 0..1, newer is higher. */
  freshness?: ReadonlyMap<string, number>;
  /** 0..1 skill success rate. */
  skillSuccessRate?: ReadonlyMap<string, number>;
  /** Documents whose validity is unverified. */
  unverified?: ReadonlySet<string>;
  /** 0 = same scope, 1 = far. */
  scopeDistance?: ReadonlyMap<string, number>;
}

/**
 * Weights of the heuristic signals. They only decide the order: no score is
 * ever rewritten or displayed as a new relevance (RET-008).
 */
export const RERANK_WEIGHTS = {
  exact: 2,
  title: 1,
  freshness: 0.5,
  skillSuccessRate: 0.5,
  unverified: -1,
  scopeDistance: -1,
} as const;

function clamp01(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * Deterministic heuristic reordering (RET-008): returns the same ids in a new
 * order. Ties keep the input order, so the result is stable.
 */
export function rerankIds(
  ids: readonly string[],
  queryTerms: ReadonlySet<string>,
  evidence: RerankEvidence,
): string[] {
  const terms = [...queryTerms].filter((term) => term.length > 1);
  const scored = ids.map((id, index) => {
    const titleTokens = tokens(evidence.titles.get(id) ?? "");
    const titleMatch = terms.some((term) => titleTokens.has(term)) ? 1 : 0;
    const score =
      RERANK_WEIGHTS.exact * (evidence.exactIds.has(id) ? 1 : 0) +
      RERANK_WEIGHTS.title * titleMatch +
      RERANK_WEIGHTS.freshness * clamp01(evidence.freshness?.get(id)) +
      RERANK_WEIGHTS.skillSuccessRate * clamp01(evidence.skillSuccessRate?.get(id)) +
      RERANK_WEIGHTS.unverified * (evidence.unverified?.has(id) ? 1 : 0) +
      RERANK_WEIGHTS.scopeDistance * clamp01(evidence.scopeDistance?.get(id));
    return { id, index, score };
  });
  return scored
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.id);
}

export interface MmrCandidate {
  id: string;
  relevance: number;
  /** Text used for the diversity similarity (snippet or title). */
  text: string;
}

export interface MmrOptions {
  /** Number of results to select; defaults to all candidates. */
  k?: number;
  /** 1 = pure relevance, 0 = pure diversity. */
  lambda?: number;
  /** Overrides the default token Jaccard similarity. */
  similarity?: (left: MmrCandidate, right: MmrCandidate) => number;
}

/** Language-aware tokens: word split for English, segmentation for Japanese. */
function tokens(text: string): Set<string> {
  return new Set(
    [...tokenizeWords(text), ...segmentJapanese(text)]
      .map((token) => token.toLowerCase())
      .filter((token) => token.length > 1),
  );
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const union = a.size + b.size;
  if (union === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  return intersection / (union - intersection);
}

/** Token Jaccard similarity in [0, 1]; empty texts are dissimilar. */
export function textSimilarity(left: MmrCandidate, right: MmrCandidate): number {
  return jaccard(tokens(left.text), tokens(right.text));
}

/**
 * Relevance used by MMR: min-max normalized RRF scores over the window, with
 * exact matches pinned to 1 so the exact tier stays a strong preference
 * (RET-007). Normalization is required because RRF scores are ~0.01 while
 * similarity is 0..1.
 */
export function mmrRelevance(
  ids: readonly string[],
  relevance: ReadonlyMap<string, number>,
  exactIds: ReadonlySet<string>,
): Map<string, number> {
  const scores = ids.map((id) => relevance.get(id) ?? 0);
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const normalize = (value: number): number => (max === min ? 1 : (value - min) / (max - min));
  return new Map(ids.map((id) => [id, exactIds.has(id) ? 1 : normalize(relevance.get(id) ?? 0)]));
}

/**
 * Maximal marginal relevance (RET-008): greedily selects the candidate that
 * balances relevance and dissimilarity to what is already selected. Ties keep
 * the input order, so the result is deterministic.
 */
export function mmrSelect(candidates: readonly MmrCandidate[], options: MmrOptions = {}): string[] {
  const lambdaInput = options.lambda ?? 0.7;
  const lambda = Number.isFinite(lambdaInput) ? Math.min(1, Math.max(0, lambdaInput)) : 0.7;
  const kInput = options.k ?? candidates.length;
  const k = Number.isFinite(kInput)
    ? Math.min(candidates.length, Math.max(0, Math.floor(kInput)))
    : candidates.length;
  // Token sets are computed once per candidate: MMR compares every pair.
  const tokenCache = new Map<string, Set<string>>();
  const cachedTokens = (candidate: MmrCandidate): Set<string> => {
    const cached = tokenCache.get(candidate.id);
    if (cached) return cached;
    const set = tokens(candidate.text);
    tokenCache.set(candidate.id, set);
    return set;
  };
  const similarity =
    options.similarity ??
    ((left: MmrCandidate, right: MmrCandidate) => jaccard(cachedTokens(left), cachedTokens(right)));
  const pool = [...candidates];
  const selected: MmrCandidate[] = [];
  while (selected.length < k && pool.length > 0) {
    let bestIndex = 0;
    let bestValue = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < pool.length; index += 1) {
      const candidate = pool[index] as MmrCandidate;
      const maxSimilarity = selected.reduce(
        (max, chosen) => Math.max(max, similarity(candidate, chosen)),
        0,
      );
      const value = lambda * candidate.relevance - (1 - lambda) * maxSimilarity;
      if (value > bestValue) {
        bestValue = value;
        bestIndex = index;
      }
    }
    const [chosen] = pool.splice(bestIndex, 1);
    if (chosen) selected.push(chosen);
  }
  return selected.map((candidate) => candidate.id);
}

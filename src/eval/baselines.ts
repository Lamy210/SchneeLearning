import { cosine, idfWeights, textFeatures, weightedNormalized } from "../retrieval/feature-hash.js";
import { normalizeForMatching, segmentJapanese, tokenizeWords } from "../retrieval/text.js";
import { scopeKeyOf } from "../shared/config.js";
import type { CorpusDocument, EvalCase } from "./dataset.js";
import { type AggregateMetrics, aggregateMetrics, type CaseRun, evaluateCase } from "./metrics.js";

/** Benchmark baselines (RB tasks 3.1): the same corpus, cases, K and machine. */
export const BASELINES = ["B0", "B1", "B2", "B3", "B4", "B9"] as const;
export type BaselineId = (typeof BASELINES)[number];

export const BASELINE_DESCRIPTIONS: Readonly<Record<BaselineId, string>> = {
  B0: "no retrieval",
  B1: "keyword (substring tokens)",
  B2: "BM25",
  B3: "trigram overlap",
  B4: "feature hashing cosine",
  B9: "Schnee full pipeline",
};

export interface BaselineDocument {
  id: string;
  title: string;
  text: string;
}

export interface BaselineOptions {
  k?: number;
  /** The full pipeline as a black box; required for B9. */
  schnee?: (query: string) => string[] | SchneeBaselineResult;
}

/** What the real pipeline returns; `noAnswer` is its own decision, not a guess. */
export interface SchneeBaselineResult {
  ids: string[];
  noAnswer: boolean;
}

function tokens(text: string): string[] {
  const normalized = normalizeForMatching(text);
  return [...tokenizeWords(normalized), ...segmentJapanese(normalized)]
    .map((token) => token.toLowerCase())
    .filter((token) => token.length > 0);
}

function documentText(document: BaselineDocument): string {
  return `${document.title}\n${document.text}`;
}

/** B1 as documented: whitespace split, every token must match (AND). */
function keywordScores(query: string, documents: readonly BaselineDocument[]): Map<string, number> {
  const queryTokens = [
    ...new Set(
      query
        .trim()
        .split(/\s+/u)
        .filter((token) => token.length > 0)
        .map((token) => token.toLowerCase()),
    ),
  ];
  const scores = new Map<string, number>();
  if (queryTokens.length === 0) return scores;
  for (const document of documents) {
    const haystack = normalizeForMatching(documentText(document));
    if (!queryTokens.every((token) => haystack.includes(token))) continue;
    const occurrences = queryTokens.reduce(
      (total, token) => total + haystack.split(token).length - 1,
      0,
    );
    scores.set(document.id, occurrences);
  }
  return scores;
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;

function bm25Scores(query: string, documents: readonly BaselineDocument[]): Map<string, number> {
  const queryTokens = tokens(query);
  const docTokens = documents.map((document) => tokens(documentText(document)));
  const averageLength =
    docTokens.reduce((sum, list) => sum + list.length, 0) / Math.max(1, docTokens.length);
  const documentFrequency = new Map<string, number>();
  for (const token of new Set(queryTokens)) {
    documentFrequency.set(token, docTokens.filter((list) => list.includes(token)).length);
  }
  const scores = new Map<string, number>();
  documents.forEach((document, index) => {
    const list = docTokens[index] as string[];
    const frequency = new Map<string, number>();
    for (const token of list) frequency.set(token, (frequency.get(token) ?? 0) + 1);
    let score = 0;
    for (const token of queryTokens) {
      const tf = frequency.get(token) ?? 0;
      if (tf === 0) continue;
      const df = documentFrequency.get(token) ?? 0;
      const idf = Math.log(1 + (documents.length - df + 0.5) / (df + 0.5));
      score +=
        (idf * tf * (BM25_K1 + 1)) /
        (tf + BM25_K1 * (1 - BM25_B + (BM25_B * list.length) / Math.max(1, averageLength)));
    }
    if (score > 0) scores.set(document.id, score);
  });
  return scores;
}

function trigrams(text: string): Set<string> {
  const chars = [...normalizeForMatching(text).replace(/\s+/gu, " ")];
  const set = new Set<string>();
  for (let index = 0; index + 3 <= chars.length; index += 1) {
    set.add(chars.slice(index, index + 3).join(""));
  }
  return set;
}

function trigramScores(query: string, documents: readonly BaselineDocument[]): Map<string, number> {
  const queryGrams = trigrams(query);
  const scores = new Map<string, number>();
  if (queryGrams.size === 0) return scores;
  for (const document of documents) {
    const documentGrams = trigrams(documentText(document));
    let overlap = 0;
    for (const gram of queryGrams) if (documentGrams.has(gram)) overlap += 1;
    if (overlap > 0) scores.set(document.id, overlap / queryGrams.size);
  }
  return scores;
}

/** B4 = the search engine's feature representation: IDF, log1p, L2, cosine. */
function featureScores(query: string, documents: readonly BaselineDocument[]): Map<string, number> {
  const documentVectors = documents.map((document) => textFeatures(documentText(document)));
  const idf = idfWeights(documentVectors);
  const queryVector = weightedNormalized(textFeatures(query), idf);
  const scores = new Map<string, number>();
  documents.forEach((document, index) => {
    const score = cosine(
      queryVector,
      weightedNormalized(documentVectors[index] as Float64Array, idf),
    );
    if (score > 0) scores.set(document.id, score);
  });
  return scores;
}

/**
 * Ranks documents for one baseline query. B0..B4 are independent lexical
 * references; B9 delegates to the full pipeline through the injected search.
 * Ties are broken by document id so every baseline is deterministic.
 */
export function rankBaseline(
  baseline: BaselineId,
  query: string,
  documents: readonly BaselineDocument[],
  options: BaselineOptions = {},
): string[] {
  const seen = new Set<string>();
  for (const document of documents) {
    if (seen.has(document.id)) throw new Error(`duplicate document id: ${document.id}`);
    seen.add(document.id);
  }
  if (baseline === "B0") return [];
  if (baseline === "B9") {
    const result = options.schnee?.(query) ?? [];
    const ids = Array.isArray(result) ? result : result.ids;
    return ids.slice(0, options.k ?? 10);
  }
  const scores =
    baseline === "B1"
      ? keywordScores(query, documents)
      : baseline === "B2"
        ? bm25Scores(query, documents)
        : baseline === "B3"
          ? trigramScores(query, documents)
          : featureScores(query, documents);
  return [...scores.entries()]
    .sort(([idA, a], [idB, b]) => b - a || (idA < idB ? -1 : 1))
    .slice(0, options.k ?? 10)
    .map(([id]) => id);
}

/** A ranking result; custom arms may report their own no-answer decision. */
export interface BaselineRanking {
  ids: string[];
  noAnswer?: boolean;
}

/** A pluggable baseline; B5-B8 (repo-lessons, embedding arms) join in P1. */
export interface BaselineSpec {
  id: string;
  description: string;
  /**
   * Async is allowed, so an embedding arm can embed the query in P1 through
   * the same interface. Ids outside the case's scoped candidates are ignored.
   */
  rank: (
    query: string,
    documents: readonly BaselineDocument[],
    options: BaselineOptions,
  ) => BaselineRanking | string[] | Promise<BaselineRanking | string[]>;
}

export interface BaselineSuiteOptions {
  cases: readonly EvalCase[];
  corpus: readonly CorpusDocument[];
  k?: number;
  /** Required to evaluate B9; the engine is driven through its public search. */
  schnee?: (query: string, scopeKey: string, k: number) => SchneeBaselineResult;
  baselines?: readonly BaselineId[];
  /** Additional arms (B5-B8) registered through the same interface. */
  extraBaselines?: readonly BaselineSpec[];
  /** One discarded ranking pass first, so caches are warm (RB-104); default true. */
  warmup?: boolean;
}

export interface BaselineSuiteResult {
  baseline: string;
  description: string;
  aggregate: AggregateMetrics;
}

function asRanking(result: BaselineRanking | string[]): BaselineRanking {
  return Array.isArray(result) ? { ids: result } : result;
}

/**
 * Runs the RecallBench cases against each baseline on the same corpus and K
 * (RB-104). Scope filtering mirrors the engine: only documents of the case's
 * scope are candidates, and custom arms cannot earn credit for others.
 */
export async function runBaselineSuite(
  options: BaselineSuiteOptions,
): Promise<BaselineSuiteResult[]> {
  const k = options.k ?? 10;
  const custom = new Map<string, BaselineSpec>();
  for (const spec of options.extraBaselines ?? []) {
    const id = spec.id.trim();
    const shadowed = (BASELINES as readonly string[]).some(
      (builtin) => builtin.toLowerCase() === id.toLowerCase(),
    );
    if (id.length === 0 || shadowed || custom.has(id)) {
      throw new Error(`duplicate baseline id: ${spec.id}`);
    }
    custom.set(id, { ...spec, id });
  }
  const byId = new Map(options.corpus.map((document) => [document.docId, document]));

  const rankFor = async (
    baseline: string,
    item: EvalCase,
  ): Promise<{ ids: string[]; noAnswer: boolean }> => {
    const scopeKey = scopeKeyOf(item.scope);
    const documents = options.corpus
      .filter((document) => scopeKeyOf(document.scope) === scopeKey)
      .map((document) => ({ id: document.docId, title: document.title, text: document.text }));
    const customSpec = custom.get(baseline);
    if (customSpec) {
      const ranking = asRanking(await customSpec.rank(item.query, documents, { k }));
      const allowed = new Set(documents.map((document) => document.id));
      const ids = ranking.ids.filter((id) => allowed.has(id)).slice(0, k);
      return { ids, noAnswer: ranking.noAnswer ?? ids.length === 0 };
    }
    if (baseline === "B9") {
      const schnee = options.schnee?.(item.query, scopeKey, k);
      const ids = schnee?.ids ?? [];
      return { ids, noAnswer: schnee?.noAnswer ?? ids.length === 0 };
    }
    const ids = rankBaseline(baseline as BaselineId, item.query, documents, { k });
    return { ids, noAnswer: ids.length === 0 };
  };

  const execute = async (baseline: string): Promise<AggregateMetrics> => {
    const runs: CaseRun[] = [];
    for (const item of options.cases) {
      const { ids, noAnswer } = await rankFor(baseline, item);
      runs.push({
        caseId: item.id,
        category: item.category,
        query: item.query,
        expected: {
          relevant: item.expected.relevant,
          noAnswer: item.expected.noAnswer,
          applicableSkills: item.expected.applicableSkills,
          unauthorizedDocIds: item.expected.unauthorizedDocIds,
        },
        retrieved: ids.map((docId) => {
          const document = byId.get(docId);
          return {
            docId,
            authorized: !item.expected.unauthorizedDocIds.includes(docId),
            validity: document?.validity ?? "active",
            duplicateOf: document?.duplicateOf ?? null,
          };
        }),
        noAnswer,
        appliedSkills: [],
      });
    }
    return aggregateMetrics(
      runs.map((run) => evaluateCase(run, k)),
      k,
    );
  };

  const results: BaselineSuiteResult[] = [];
  for (const baseline of [...(options.baselines ?? BASELINES), ...custom.keys()]) {
    if (baseline === "B9" && !options.schnee) continue;
    if (options.warmup !== false) {
      // Warm only the ranking path; the warmup never contributes metrics.
      for (const item of options.cases) await rankFor(baseline, item);
    }
    results.push({
      baseline,
      description:
        custom.get(baseline)?.description ??
        BASELINE_DESCRIPTIONS[baseline as BaselineId] ??
        baseline,
      aggregate: await execute(baseline),
    });
  }
  return results;
}

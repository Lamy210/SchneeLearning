import { cosine, textFeatures } from "../retrieval/feature-hash.js";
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
  schnee?: (query: string) => string[];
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

function keywordScores(query: string, documents: readonly BaselineDocument[]): Map<string, number> {
  const queryTokens = [...new Set(tokens(query))];
  const scores = new Map<string, number>();
  for (const document of documents) {
    const haystack = normalizeForMatching(documentText(document));
    let score = 0;
    for (const token of queryTokens) if (haystack.includes(token)) score += 1;
    if (score > 0) scores.set(document.id, score);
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

function featureScores(query: string, documents: readonly BaselineDocument[]): Map<string, number> {
  const queryVector = textFeatures(query);
  const scores = new Map<string, number>();
  for (const document of documents) {
    const score = cosine(
      Float32Array.from(queryVector),
      Float32Array.from(textFeatures(documentText(document))),
    );
    if (score > 0) scores.set(document.id, score);
  }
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
  if (baseline === "B0") return [];
  if (baseline === "B9") return (options.schnee?.(query) ?? []).slice(0, options.k ?? 10);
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

export interface BaselineSuiteOptions {
  cases: readonly EvalCase[];
  corpus: readonly CorpusDocument[];
  k?: number;
  /** Required to evaluate B9; the engine is driven through its public search. */
  schnee?: (query: string, scopeKey: string) => string[];
  baselines?: readonly BaselineId[];
}

export interface BaselineSuiteResult {
  baseline: BaselineId;
  description: string;
  aggregate: AggregateMetrics;
}

/**
 * Runs the RecallBench cases against each baseline on the same corpus and K
 * (RB-104). Scope filtering mirrors the engine: only documents of the case's
 * scope are candidates.
 */
export function runBaselineSuite(options: BaselineSuiteOptions): BaselineSuiteResult[] {
  const k = options.k ?? 10;
  const results: BaselineSuiteResult[] = [];
  for (const baseline of options.baselines ?? BASELINES) {
    if (baseline === "B9" && !options.schnee) continue;
    const runs: CaseRun[] = options.cases.map((item) => {
      const scopeKey = scopeKeyOf(item.scope);
      const documents = options.corpus
        .filter((document) => scopeKeyOf(document.scope) === scopeKey)
        .map((document) => ({
          id: document.docId,
          title: document.title,
          text: document.text,
        }));
      const ranked =
        baseline === "B9"
          ? (options.schnee?.(item.query, scopeKey) ?? [])
          : rankBaseline(baseline, item.query, documents, { k });
      const byId = new Map(options.corpus.map((document) => [document.docId, document]));
      return {
        caseId: item.id,
        category: item.category,
        query: item.query,
        expected: {
          relevant: item.expected.relevant,
          noAnswer: item.expected.noAnswer,
          applicableSkills: item.expected.applicableSkills,
          unauthorizedDocIds: item.expected.unauthorizedDocIds,
        },
        retrieved: ranked.map((docId) => {
          const document = byId.get(docId);
          return {
            docId,
            authorized: !item.expected.unauthorizedDocIds.includes(docId),
            validity: document?.validity ?? "active",
            duplicateOf: document?.duplicateOf ?? null,
          };
        }),
        noAnswer: ranked.length === 0,
        appliedSkills: [],
      };
    });
    results.push({
      baseline,
      description: BASELINE_DESCRIPTIONS[baseline],
      aggregate: aggregateMetrics(
        runs.map((run) => evaluateCase(run, k)),
        k,
      ),
    });
  }
  return results;
}

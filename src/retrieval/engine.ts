import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../memory/local/db.js";
import { contentHash, sha256 } from "../shared/hash.js";
import { type AdaptiveBounds, type AdaptiveConfig, selectAdaptivePlan } from "./adaptive.js";
import { denseIndexBytes, scanDenseVectors } from "./dense/store.js";
import {
  cosine,
  float64FromBlob,
  float64ToBlob,
  fromBlob,
  idfWeights,
  textFeatures,
  toBlob,
  weightedNormalized,
} from "./feature-hash.js";
import { type RankedList, reciprocalRankFusion } from "./fuse.js";
import { planQuery } from "./planner.js";
import { mmrRelevance, mmrSelect, rerankIds } from "./rerank.js";
import { expandQuery, type TermDictionary } from "./terms.js";
import {
  analyze,
  detectLanguage,
  escapeFtsToken,
  normalizeForMatching,
  segmentJapanese,
  tokenizeWords,
} from "./text.js";

/**
 * Default BM25 column weights for doc_bm25, in declaration order (id is
 * UNINDEXED, then title, body, tags): a title hit is a stronger signal than a
 * body hit, and tags sit in between. Provisional until a RecallBench ablation
 * (ADR-0017); configurable via retrieval.bm25ColumnWeights.
 */
export const BM25_COLUMN_WEIGHTS = [1, 3, 1, 2] as const;

export const DEFAULT_ARM_WEIGHTS: Readonly<Record<string, number>> = {
  bm25: 1.0,
  trigram: 0.8,
  feature: 0.6,
  instr: 0.5,
  dense: 1.0,
};

export interface SearchDocumentInput {
  id: string;
  kind: string;
  scopeKey: string;
  title: string;
  text: string;
  tags?: string[];
  status?: "active" | "revoked" | "superseded" | "expired" | "quarantined";
  expiresAt?: string;
}

export const DEFAULT_CONTEXT_BUDGET = 2000;

/** Token charge of one hit: snippet length plus fixed overhead. */
export function contextCostOf(snippet: string): number {
  return Math.ceil(snippet.length / 4) + 8;
}

export interface SearchHit {
  documentId: string;
  rank: number;
  fusedScore: number;
  arms: { arm: string; rank: number }[];
  snippet: string;
  validity: { status: "active"; checkedAt: string };
}

export interface SearchResponse {
  query: string;
  plan: {
    klass: string;
    /** Why this class was chosen (RET-006). */
    classificationReason: string;
    language: string;
    arms: string[];
    degraded: string[];
    adaptive?: { version: number; applied: boolean; reason: string; clamped: string[] };
  };
  hits: SearchHit[];
  /**
   * True when the top ranked supported match is not backed by a strong arm;
   * hits is empty then. It is decided on the ranked candidates, so the inverse
   * does not hold: hits can also be empty while noAnswer is false (a
   * concurrent revocation or a tight token budget).
   */
  noAnswer: boolean;
  truncated: boolean;
  /** Context tokens the returned hits use (0 for an empty result). */
  tokensUsed: number;
}

export interface DenseSearchInput {
  /** Vectors of another model are never mixed in. */
  modelId: string;
  /** Query embedding, already E5-prefixed and L2-normalized by the caller. */
  queryVector: Float32Array;
  minSimilarity?: number;
  maxScanBytes?: number;
}

export interface SearchOptions {
  /** Resolved from the Principal's grants by the caller; never optional. */
  scopeKey: string;
  limit?: number;
  budgetTokens?: number;
  /** Enables the dense arm for this query (DENSE-001). Omitted when unavailable. */
  dense?: DenseSearchInput;
  /** Heuristic reordering of the top candidates; scores are never rewritten (RET-008). */
  rerank?: boolean;
  /** MMR diversification over the top candidates (RET-008). */
  mmr?: boolean;
  /** MMR relevance/diversity balance, 1 = pure relevance. */
  mmrLambda?: number;
}

const FEATURE_MIN_SIMILARITY = 0.08;

/** Particles and function words that would only produce noise from a substring scan. */
const SHORT_STOPWORDS: ReadonlySet<string> = new Set([
  // Only one- and two-character words can reach this filter.
  "a",
  "an",
  "as",
  "at",
  "be",
  "by",
  "do",
  "if",
  "in",
  "is",
  "it",
  "no",
  "of",
  "on",
  "or",
  "so",
  "to",
  "up",
  "we",
  "の",
  "は",
  "を",
  "に",
  "が",
  "で",
  "と",
  "も",
  "や",
  "へ",
  "て",
  "た",
  "だ",
  "な",
  "か",
  "ね",
  "よ",
]);

/**
 * Arms whose match counts as evidence of relevance (SRCH-038). Anything not
 * listed - the trigram and instr substring arms and future arms - is weak until
 * calibrated, and dense only counts when a similarity floor was applied.
 * Exact matches are always evidence. This is a provisional heuristic: no
 * calibration study exists yet (search-engine.md §6.4), and RRF scores are
 * deliberately not used.
 */
const STRONG_ARMS: ReadonlySet<string> = new Set(["bm25", "feature"]);

function normalizeExpiry(value: string | undefined): string | null {
  if (value === undefined) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`invalid expiresAt: ${value}`);
  return new Date(ms).toISOString();
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class SearchEngine {
  constructor(
    private readonly db: DatabaseSync,
    private readonly weights: Readonly<Record<string, number>> = DEFAULT_ARM_WEIGHTS,
    private readonly k = 60,
    private readonly adaptive?: { config: AdaptiveConfig; bounds?: AdaptiveBounds },
    private readonly bm25ColumnWeights: readonly number[] = BM25_COLUMN_WEIGHTS,
    private readonly termDictionary?: TermDictionary,
  ) {
    if (bm25ColumnWeights.length !== 4) {
      throw new Error("bm25ColumnWeights must have one entry per doc_bm25 column");
    }
  }

  /**
   * True when the stored document already has this content and status AND its
   * derived rows are intact, so a sync can skip the re-index (the content hash
   * covers text, tags, expiry and status). A crash between an upsert and
   * rebuildFeatures leaves the document without feature rows; reporting it as
   * not current lets the next sync heal it.
   */
  isDocumentCurrent(input: SearchDocumentInput): boolean {
    const row = this.db
      .prepare(
        `SELECT m.content_hash AS content_hash, m.status AS status,
           EXISTS(SELECT 1 FROM doc_bm25_map WHERE id = m.id) AS has_bm25,
           EXISTS(SELECT 1 FROM doc_trigram_map WHERE id = m.id) AS has_trigram,
           EXISTS(SELECT 1 FROM doc_features f WHERE f.id = m.id AND f.content_hash = m.content_hash) AS has_features
         FROM doc_meta m WHERE m.id = ?`,
      )
      .get(input.id) as
      | {
          content_hash: string;
          status: string;
          has_bm25: number;
          has_trigram: number;
          has_features: number;
        }
      | undefined;
    return (
      row?.content_hash === contentHash(input) &&
      row.status === (input.status ?? "active") &&
      row.has_bm25 === 1 &&
      row.has_trigram === 1 &&
      row.has_features === 1
    );
  }

  upsertDocument(input: SearchDocumentInput): void {
    // FTS row and map row must move together: a crash between them would
    // orphan a rowid that FTS5 later reuses. Not reentrant: callers must not
    // already hold a transaction (withTransaction issues BEGIN IMMEDIATE).
    withTransaction(this.db, () => this.writeDocument(input));
  }

  private writeDocument(input: SearchDocumentInput): void {
    const status = input.status ?? "active";
    const body = [input.title, input.text, ...(input.tags ?? [])].join("\n");
    const hash = contentHash(input);
    this.db
      .prepare(
        `INSERT INTO doc_meta (id, kind, scope_key, status, revoked, expires_at, content_hash, title, language)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, scope_key=excluded.scope_key, status=excluded.status,
           revoked=excluded.revoked, expires_at=excluded.expires_at, content_hash=excluded.content_hash,
           title=excluded.title, language=excluded.language`,
      )
      .run(
        input.id,
        input.kind,
        input.scopeKey,
        status,
        status === "revoked" ? 1 : 0,
        normalizeExpiry(input.expiresAt),
        hash,
        input.title,
        detectLanguage(body),
      );
    // Content changed: the old vectors are unusable and are recomputed later (DENSE-003).
    this.db
      .prepare("DELETE FROM doc_vectors WHERE id = ? AND content_hash != ?")
      .run(input.id, hash);

    this.removeIndexRows(input.id);
    const segmented = [
      ...tokenizeWords(body).map((word) => word.toLowerCase()),
      ...segmentJapanese(body),
    ].join(" ");
    const bm25 = this.db
      .prepare("INSERT INTO doc_bm25 (id, title, body, tags) VALUES (?, ?, ?, ?)")
      .run(input.id, input.title, segmented, (input.tags ?? []).join(" "));
    this.db
      .prepare("INSERT INTO doc_bm25_map (id, fts_rowid) VALUES (?, ?)")
      .run(input.id, Number(bm25.lastInsertRowid));
    const trigram = this.db
      .prepare("INSERT INTO doc_trigram (id, body) VALUES (?, ?)")
      .run(input.id, normalizeForMatching(body));
    this.db
      .prepare("INSERT INTO doc_trigram_map (id, fts_rowid) VALUES (?, ?)")
      .run(input.id, Number(trigram.lastInsertRowid));
    const insertExact = this.db.prepare(
      "INSERT OR IGNORE INTO doc_exact (id, field, value) VALUES (?, ?, ?)",
    );
    for (const term of analyze(body)) insertExact.run(input.id, "term", term);
    for (const token of tokenizeWords(body)) {
      if (token.includes("/") || /\d/.test(token)) insertExact.run(input.id, "token", token);
    }
    this.db
      .prepare("INSERT INTO doc_feature_raw (id, features, content_hash) VALUES (?, ?, ?)")
      .run(input.id, float64ToBlob(textFeatures(body)), contentHash(input));
  }

  private removeIndexRows(id: string): void {
    this.removeFtsRow("doc_bm25", "doc_bm25_map", id);
    this.removeFtsRow("doc_trigram", "doc_trigram_map", id);
    this.db.prepare("DELETE FROM doc_exact WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM doc_feature_raw WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM doc_features WHERE id = ?").run(id);
  }

  /**
   * Deletes one FTS row by its mapped rowid. Filtering on the UNINDEXED id
   * column would scan the whole FTS index on every upsert.
   */
  private removeFtsRow(
    ftsTable: "doc_bm25" | "doc_trigram",
    mapTable: "doc_bm25_map" | "doc_trigram_map",
    id: string,
  ): void {
    const row = this.db.prepare(`SELECT fts_rowid FROM ${mapTable} WHERE id = ?`).get(id) as
      | { fts_rowid: number }
      | undefined;
    if (row === undefined) return;
    this.db.prepare(`DELETE FROM ${ftsTable} WHERE rowid = ?`).run(row.fts_rowid);
    this.db.prepare(`DELETE FROM ${mapTable} WHERE id = ?`).run(id);
  }

  removeDocument(id: string): void {
    withTransaction(this.db, () => {
      this.removeIndexRows(id);
      this.db.prepare("DELETE FROM doc_vectors WHERE id = ?").run(id);
      this.db.prepare("DELETE FROM doc_meta WHERE id = ?").run(id);
    });
  }

  /** Bytes occupied by stored vectors, for evaluation reports (DENSE-008). */
  denseIndexBytes(): number {
    return denseIndexBytes(this.db);
  }

  /** Recomputes corpus IDF and dense vectors. Required after corpus changes. */
  rebuildFeatures(): void {
    const rows = this.db
      .prepare("SELECT id, features, content_hash FROM doc_feature_raw ORDER BY id")
      .all() as { id: string; features: Uint8Array; content_hash: string }[];
    const vectors = rows.map((row) => float64FromBlob(row.features));
    const idf = idfWeights(vectors);
    const idfVersion = sha256(new Uint8Array(idf.buffer)).slice(0, 16);
    const upsert = this.db.prepare(
      "INSERT OR REPLACE INTO doc_features (id, vector, idf_version, content_hash) VALUES (?, ?, ?, ?)",
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM doc_features").run();
      rows.forEach((row, index) => {
        const weighted = weightedNormalized(vectors[index] ?? new Float64Array(), idf);
        upsert.run(row.id, toBlob(weighted), idfVersion, row.content_hash);
      });
      this.db
        .prepare("INSERT OR REPLACE INTO feature_meta (key, value) VALUES ('idf', ?)")
        .run(JSON.stringify([...idf]));
      this.db
        .prepare("INSERT OR REPLACE INTO feature_meta (key, value) VALUES ('idf_version', ?)")
        .run(idfVersion);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private visibleClause(options: SearchOptions, now: string): { sql: string; params: string[] } {
    return {
      sql: "m.status = 'active' AND m.revoked = 0 AND (m.expires_at IS NULL OR m.expires_at > ?) AND m.scope_key = ?",
      params: [now, options.scopeKey],
    };
  }

  search(raw: string, options: SearchOptions): SearchResponse {
    const plan = planQuery(raw);
    const degraded: string[] = [];
    const arms: RankedList[] = [];
    const exactRank = new Map<string, number>();
    const limit = options.limit ?? 10;
    const adaptive = this.adaptive
      ? selectAdaptivePlan(plan.klass, this.adaptive.config, {
          ...(this.adaptive.bounds ? { bounds: this.adaptive.bounds } : {}),
          baselineWeights: this.weights,
        })
      : undefined;
    const effectiveWeights = adaptive?.weights ?? this.weights;
    const armEnabled = (arm: string): boolean =>
      adaptive === undefined || adaptive.enabledArms.includes(arm);
    const candidates = Math.min(adaptive?.maxCandidates ?? 100, Math.max(limit * 3, 24));
    const now = new Date().toISOString();
    const visible = this.visibleClause(options, now);

    if (plan.klass === "empty") {
      return {
        query: raw,
        plan: {
          klass: plan.klass,
          classificationReason: plan.classificationReason,
          language: plan.language,
          arms: [],
          degraded,
          ...(adaptive
            ? {
                adaptive: {
                  version: adaptive.version,
                  applied: adaptive.applied,
                  reason: adaptive.reason,
                  clamped: adaptive.clamped,
                },
              }
            : {}),
        },
        hits: [],
        noAnswer: true,
        truncated: false,
        tokensUsed: 0,
      };
    }

    const exactTerms = [...new Set(plan.exactTerms)];
    if (exactTerms.length > 0) {
      try {
        const placeholders = exactTerms.map(() => "?").join(",");
        const rows = this.db
          .prepare(
            `SELECT DISTINCT e.id FROM doc_exact e JOIN doc_meta m ON m.id = e.id
             WHERE ${visible.sql} AND e.value IN (${placeholders}) ORDER BY e.id LIMIT ?`,
          )
          .all(...visible.params, ...exactTerms, candidates) as { id: string }[];
        const ids = rows.map((row) => row.id);
        ids.forEach((id, index) => {
          exactRank.set(id, index);
        });
      } catch {
        degraded.push("exact");
      }
    }

    const bm25Tokens = [...new Set([...analyze(raw), ...segmentJapanese(raw)])];
    if (bm25Tokens.length > 0 && armEnabled("bm25")) {
      try {
        const match = [
          ...bm25Tokens.map(escapeFtsToken),
          ...plan.quoted.map((phrase) => escapeFtsToken(phrase)),
        ].join(" OR ");
        const rows = this.db
          .prepare(
            `SELECT doc_bm25.id AS id FROM doc_bm25 JOIN doc_meta m ON m.id = doc_bm25.id
             WHERE ${visible.sql} AND doc_bm25 MATCH ? ORDER BY bm25(doc_bm25, ${this.bm25ColumnWeights.join(", ")}), doc_bm25.id LIMIT ?`,
          )
          .all(...visible.params, match, candidates) as { id: string }[];
        arms.push({ arm: "bm25", ids: rows.map((row) => row.id) });
      } catch {
        degraded.push("bm25");
      }
    }

    // Dictionary expansion: the alternatives are searched as their own arm;
    // the original query is never removed (RET-005).
    if (this.termDictionary && armEnabled("dictionary")) {
      const alternatives = expandQuery(raw, this.termDictionary).expanded;
      if (alternatives.length > 0) {
        try {
          const match = alternatives.map(escapeFtsToken).join(" OR ");
          const rows = this.db
            .prepare(
              `SELECT doc_bm25.id AS id FROM doc_bm25 JOIN doc_meta m ON m.id = doc_bm25.id
               WHERE ${visible.sql} AND doc_bm25 MATCH ?
               ORDER BY bm25(doc_bm25, ${this.bm25ColumnWeights.join(", ")}), doc_bm25.id LIMIT ?`,
            )
            .all(...visible.params, match, candidates) as { id: string }[];
          arms.push({ arm: "dictionary", ids: rows.map((row) => row.id) });
        } catch {
          degraded.push("dictionary");
        }
      }
    }

    const normalizedQuery = normalizeForMatching(plan.quoted[0] ?? raw);
    if ([...normalizedQuery].length >= 3 && armEnabled("trigram")) {
      try {
        const rows = this.db
          .prepare(
            `SELECT doc_trigram.id AS id FROM doc_trigram JOIN doc_meta m ON m.id = doc_trigram.id
             WHERE ${visible.sql} AND doc_trigram MATCH ?
             ORDER BY bm25(doc_trigram), doc_trigram.id LIMIT ?`,
          )
          .all(...visible.params, escapeFtsToken(normalizedQuery), candidates) as { id: string }[];
        arms.push({ arm: "trigram", ids: rows.map((row) => row.id) });
      } catch {
        degraded.push("trigram");
      }
    }

    // Short tokens cannot use the trigram index. The substring scan is only a
    // fallback - it runs when bm25 and trigram produced nothing (feature and
    // exact run later or separately) - so a common word or a particle never
    // pays for a full scan.
    if (armEnabled("instr") && !arms.some((list) => list.ids.length > 0)) {
      const shortTokens = [
        ...new Set(
          [...analyze(raw), ...segmentJapanese(raw)]
            .map((token) => normalizeForMatching(token))
            .filter((token) => {
              const length = [...token].length;
              return length > 0 && length < 3 && !SHORT_STOPWORDS.has(token);
            }),
        ),
      ];
      if (shortTokens.length > 0) {
        try {
          const clauses = shortTokens.map(() => "instr(doc_bm25.body, ?) > 0");
          // More matched short tokens first, then the deterministic id order.
          // Parenthesized: + binds tighter than > otherwise.
          const score = clauses.map((clause) => `(${clause})`).join(" + ");
          const rows = this.db
            .prepare(
              `SELECT doc_bm25.id AS id FROM doc_bm25 JOIN doc_meta m ON m.id = doc_bm25.id
               WHERE ${visible.sql} AND (${clauses.join(" OR ")})
               ORDER BY (${score}) DESC, doc_bm25.id LIMIT ?`,
            )
            .all(...visible.params, ...shortTokens, ...shortTokens, candidates) as {
            id: string;
          }[];
          arms.push({ arm: "instr", ids: rows.map((row) => row.id) });
        } catch {
          degraded.push("instr");
        }
      }
    }

    const idfRow = this.db.prepare("SELECT value FROM feature_meta WHERE key = 'idf'").get() as
      | { value: string }
      | undefined;
    if (!armEnabled("feature")) {
      // disabled by the adaptive plan
    } else if (idfRow) {
      try {
        const idf = JSON.parse(idfRow.value) as number[];
        const query = weightedNormalized(textFeatures(raw), idf);
        const rows = this.db
          .prepare(
            `SELECT f.id AS id, f.vector AS vector FROM doc_features f JOIN doc_meta m ON m.id = f.id
             WHERE ${visible.sql}`,
          )
          .all(...visible.params) as { id: string; vector: Uint8Array }[];
        // Float64 keeps the exact cosine values for the threshold and ordering.
        const similarities = new Float64Array(rows.length);
        for (let index = 0; index < rows.length; index += 1) {
          const row = rows[index];
          if (row) similarities[index] = cosine(query, fromBlob(row.vector));
        }
        const ids = rows.map((row) => row.id);
        // Rank indices instead of allocating one object per document.
        const kept: number[] = [];
        for (let index = 0; index < similarities.length; index += 1) {
          if ((similarities[index] ?? 0) >= FEATURE_MIN_SIMILARITY) kept.push(index);
        }
        kept.sort((a, b) => {
          const left = similarities[a] ?? 0;
          const right = similarities[b] ?? 0;
          if (left !== right) return right - left;
          return compareIds(ids[a] ?? "", ids[b] ?? "");
        });
        arms.push({
          arm: "feature",
          ids: kept.slice(0, candidates).map((index) => ids[index] ?? ""),
        });
      } catch {
        degraded.push("feature");
      }
    } else {
      degraded.push("feature");
    }

    if (options.dense) {
      try {
        const scanned = scanDenseVectors(this.db, {
          modelId: options.dense.modelId,
          scopeKey: options.scopeKey,
          queryVector: options.dense.queryVector,
          now,
          limit: candidates,
          ...(options.dense.minSimilarity !== undefined
            ? { minSimilarity: options.dense.minSimilarity }
            : {}),
          ...(options.dense.maxScanBytes !== undefined
            ? { maxScanBytes: options.dense.maxScanBytes }
            : {}),
        });
        arms.push({ arm: "dense", ids: scanned.ids });
      } catch {
        // Not installed, failed or out of memory: the other arms continue (DENSE-001).
        degraded.push("dense");
      }
    }

    // The adaptive plan tunes the lexical arms; an explicitly supplied dense
    // query always runs and keeps its configured baseline weight.
    const fusionWeights = { ...effectiveWeights, dense: this.weights.dense ?? 1 };
    const fused = reciprocalRankFusion(arms, fusionWeights, this.k);
    for (const id of exactRank.keys()) if (!fused.has(id)) fused.set(id, 0);
    const ranked = [...fused.entries()].sort(([idA, scoreA], [idB, scoreB]) => {
      const tierA = exactRank.has(idA) ? 0 : 1;
      const tierB = exactRank.has(idB) ? 0 : 1;
      if (tierA !== tierB) return tierA - tierB;
      if (scoreB !== scoreA) return scoreB - scoreA;
      const rankA = exactRank.get(idA) ?? Number.POSITIVE_INFINITY;
      const rankB = exactRank.get(idB) ?? Number.POSITIVE_INFINITY;
      if (rankA !== rankB) return rankA - rankB;
      return compareIds(idA, idB);
    });
    let selected = ranked.map(([id]) => id);
    if (options.rerank === true || options.mmr === true) {
      // Only the head can be reordered; titles are read for that window.
      const windowSize = Math.min(selected.length, Math.max(limit * 3, 24));
      const window = selected.slice(0, windowSize);
      const titles = new Map<string, string>();
      // Same visibility clause as every other query, for defense in depth.
      const titleStatement = this.db.prepare(
        `SELECT title FROM doc_meta m WHERE m.id = ? AND ${visible.sql}`,
      );
      for (const id of window) {
        const row = titleStatement.get(id, ...visible.params) as { title: string } | undefined;
        if (row) titles.set(id, row.title);
      }
      if (options.rerank === true) {
        const queryTerms = new Set(
          [...analyze(raw), ...segmentJapanese(raw)].map((term) => term.toLowerCase()),
        );
        selected = [
          ...rerankIds(window, queryTerms, { titles, exactIds: new Set(exactRank.keys()) }),
          ...selected.slice(windowSize),
        ];
      }
      if (options.mmr === true) {
        // MMR runs after reranking and supersedes that order (the reranked
        // list is the pool, so it still decides ties). Relevance is normalized
        // and keeps the exact tier (RET-008, RET-007).
        const windowIds = selected.slice(0, windowSize);
        const relevance = mmrRelevance(windowIds, new Map(ranked), new Set(exactRank.keys()));
        const diverse = mmrSelect(
          windowIds.map((id) => ({
            id,
            relevance: relevance.get(id) ?? 0,
            text: titles.get(id) ?? "",
          })),
          {
            k: windowSize,
            ...(options.mmrLambda !== undefined ? { lambda: options.mmrLambda } : {}),
          },
        );
        selected = [...diverse, ...selected.slice(windowSize)];
      }
    }
    // Evidence is judged on the ranked candidates, before the limit and the
    // token budget, and the top match type must itself be relevant (SRCH-038).
    const strongArms = new Set(STRONG_ARMS);
    if (options.dense?.minSimilarity !== undefined) strongArms.add("dense");
    const strongIds = new Set<string>(exactRank.keys());
    for (const list of arms) {
      if (!strongArms.has(list.arm)) continue;
      for (const id of list.ids) strongIds.add(id);
    }
    // An unfloored dense arm ranks every document, so a dense-only hit cannot
    // take the top slot away from a genuinely supported match.
    const denseIds = new Set<string>();
    const otherArmIds = new Set<string>();
    if (!strongArms.has("dense")) {
      for (const list of arms) {
        const target = list.arm === "dense" ? denseIds : otherArmIds;
        for (const id of list.ids) target.add(id);
      }
    }
    const topId = strongArms.has("dense")
      ? selected[0]
      : selected.find((id) => !denseIds.has(id) || otherArmIds.has(id) || exactRank.has(id));
    const topMatchSupported = topId !== undefined && strongIds.has(topId);

    const ordered: [string, number][] = selected
      .slice(0, limit)
      .map((id) => [id, fused.get(id) ?? 0]);

    const armRanks = new Map<string, { arm: string; rank: number }[]>();
    for (const list of arms) {
      list.ids.forEach((id, index) => {
        const entry = armRanks.get(id) ?? [];
        entry.push({ arm: list.arm, rank: index + 1 });
        armRanks.set(id, entry);
      });
    }
    // Exact matches are arm evidence too, so hits describe why they matched.
    for (const [id, rank] of exactRank) {
      const entry = armRanks.get(id) ?? [];
      entry.unshift({ arm: "exact", rank: rank + 1 });
      armRanks.set(id, entry);
    }

    const checkedAt = new Date().toISOString();
    const budget = options.budgetTokens ?? DEFAULT_CONTEXT_BUDGET;
    let used = 0;
    let truncated = false;
    const hits: SearchHit[] = [];
    const validityStatement = this.db.prepare(
      `SELECT title FROM doc_meta m WHERE m.id = ? AND ${visible.sql}`,
    );
    for (const [documentId, fusedScore] of ordered) {
      const meta = validityStatement.get(documentId, ...visible.params) as
        | { title: string }
        | undefined;
      if (!meta) continue; // revoked or out of scope since the arms ran
      const snippet = meta.title;
      const cost = contextCostOf(snippet);
      if (used + cost > budget) {
        truncated = true;
        break;
      }
      used += cost;
      hits.push({
        documentId,
        rank: hits.length + 1,
        fusedScore,
        arms: armRanks.get(documentId) ?? [],
        snippet,
        validity: { status: "active", checkedAt },
      });
    }

    return {
      query: raw,
      plan: {
        klass: plan.klass,
        classificationReason: plan.classificationReason,
        language: plan.language,
        arms: arms.map((list) => list.arm),
        degraded,
        ...(adaptive
          ? {
              adaptive: {
                version: adaptive.version,
                applied: adaptive.applied,
                reason: adaptive.reason,
                clamped: adaptive.clamped,
              },
            }
          : {}),
      },
      // SRCH-038: no-answer when the top match is not supported by a strong
      // arm. The context is empty then, so nothing is injected.
      hits: topMatchSupported ? hits : [],
      noAnswer: !topMatchSupported,
      truncated: topMatchSupported && truncated,
      tokensUsed: topMatchSupported ? used : 0,
    };
  }
}

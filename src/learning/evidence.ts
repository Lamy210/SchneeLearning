/**
 * Evidence grouping, self-citation detection, and update priority (LEARN-091,
 * LEARN-092, LEARN-094).
 */

import type { z } from "zod";
import type { evidenceRefSchema } from "../shared/schemas.js";

type EvidenceRef = z.infer<typeof evidenceRefSchema>;

/**
 * Count distinct source groups across evidence refs (LEARN-091).
 * Refs without a sourceGroup each count as one independent group.
 */
export function countDistinctSourceGroups(
  refs: readonly Pick<EvidenceRef, "sourceGroup">[],
): number {
  const groups = new Set<string>();
  let anonymous = 0;
  for (const ref of refs) {
    if (ref.sourceGroup) {
      groups.add(ref.sourceGroup);
    } else {
      anonymous += 1;
    }
  }
  return groups.size + anonymous;
}

/**
 * Whether the evidence ref points to AI-generated knowledge that must not
 * amplify confidence when re-cited (LEARN-092).
 *
 * Detection heuristics:
 * - `type === "skill"` (skills are always generated)
 * - id prefixed with `kn_` or `cd_` (knowledge records / candidates)
 */
export function isAiGeneratedCitation(ref: Pick<EvidenceRef, "type" | "id">): boolean {
  if (ref.type === "skill") return true;
  if (typeof ref.id === "string") {
    if (ref.id.startsWith("kn_") || ref.id.startsWith("cd_")) return true;
  }
  return false;
}

export interface ExistingKnowledgeSummary {
  id: string;
  statement: string;
  normalizedText?: string;
}

export interface UpdatePriorityResult {
  /** "update" when the candidate should replace an existing record; "merge"
   *  when it should be combined; undefined when no related record exists. */
  action?: "update" | "merge";
  targetId?: string;
  reason?: string;
}

/**
 * Decide whether a new candidate should update an existing knowledge record
 * instead of creating a duplicate (LEARN-094).
 *
 * Current implementation uses exact normalized-text match as the signal for
 * "update" and a substring containment check as the signal for "merge".
 * Semantic similarity is out of scope until embeddings land in P1.
 */
export function checkUpdatePriority(
  candidateStatement: string,
  existingRecords: readonly ExistingKnowledgeSummary[],
): UpdatePriorityResult {
  const normalizedCandidate = normalizeForComparison(candidateStatement);
  if (!normalizedCandidate) return {};

  for (const record of existingRecords) {
    const normalizedExisting = record.normalizedText ?? normalizeForComparison(record.statement);
    if (!normalizedExisting) continue;

    // Exact match → update (same lesson restated)
    if (normalizedCandidate === normalizedExisting) {
      return {
        action: "update",
        targetId: record.id,
        reason: "exact normalized text match",
      };
    }

    // Substring containment → merge (candidate extends existing)
    if (
      normalizedCandidate.includes(normalizedExisting) ||
      normalizedExisting.includes(normalizedCandidate)
    ) {
      return {
        action: "merge",
        targetId: record.id,
        reason: "substring containment",
      };
    }
  }

  return {};
}

/** Default threshold for near-duplicate detection via Jaccard similarity (LEARN-085). */
export const NEAR_DUPLICATE_THRESHOLD = 0.6;

/**
 * Compute Jaccard similarity between two texts based on whitespace-delimited
 * tokens. Used for near-duplicate detection (LEARN-085).
 *
 * Returns a value in [0, 1]. Empty inputs yield 0.
 */
export function jaccardSimilarity(a: string, b: string): number {
  const setA = new Set(tokenize(a));
  const setB = new Set(tokenize(b));
  if (setA.size === 0 && setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Split on whitespace, lowercase, filter empty tokens. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

export interface NearDuplicateMatch {
  targetId: string;
  similarity: number;
}

/**
 * Find existing records that are near-duplicates of the candidate statement
 * (LEARN-085). Returns matches above the threshold, sorted by similarity
 * descending.
 */
export function findNearDuplicates(
  candidateStatement: string,
  existingRecords: readonly ExistingKnowledgeSummary[],
  threshold: number = NEAR_DUPLICATE_THRESHOLD,
): NearDuplicateMatch[] {
  const normalizedCandidate = normalizeForComparison(candidateStatement);
  if (!normalizedCandidate) return [];

  const matches: NearDuplicateMatch[] = [];
  for (const record of existingRecords) {
    const normalizedExisting = record.normalizedText ?? normalizeForComparison(record.statement);
    if (!normalizedExisting) continue;

    const similarity = jaccardSimilarity(normalizedCandidate, normalizedExisting);
    if (similarity >= threshold) {
      matches.push({ targetId: record.id, similarity });
    }
  }

  return matches.sort((a, b) => b.similarity - a.similarity);
}

/**
 * Detect contradictions between a candidate statement and existing active
 * knowledge records (LEARN-086).
 *
 * A contradiction is identified when:
 * - Both statements share significant overlapping tokens (Jaccard >= 0.3)
 * - One contains explicit negation of the other's key assertion
 *
 * This is a heuristic; semantic contradiction detection requires embeddings
 * (P1 scope). Returns matching record IDs that appear to contradict.
 */
export function detectContradictions(
  candidateStatement: string,
  existingRecords: readonly ExistingKnowledgeSummary[],
): string[] {
  const normalizedCandidate = normalizeForComparison(candidateStatement);
  if (!normalizedCandidate) return [];

  const contradictions: string[] = [];
  // English negations use word boundaries; Japanese negations are substring-matched
  // because \b does not work with non-Latin scripts.
  const EN_NEGATION = /\b(not|never|no|don't|doesn't|didn't|won't|shouldn't|mustn't|cannot)\b/i;
  const JP_NEGATION = /禁止|しない|すべきでない|してはいけない|ならない|できません|いけない/;

  for (const record of existingRecords) {
    const normalizedExisting =
      record.normalizedText ?? normalizeForComparison(record.statement);
    if (!normalizedExisting) continue;

    // Check overlap — for Japanese text (no whitespace-delimited tokens),
    // fall back to character-level Jaccard similarity.
    const hasJapanese = /[\u3000-\u9fff]/.test(normalizedCandidate) ||
      /[\u3000-\u9fff]/.test(normalizedExisting);
    const similarity = hasJapanese
      ? charJaccardSimilarity(normalizedCandidate, normalizedExisting)
      : jaccardSimilarity(normalizedCandidate, normalizedExisting);
    if (similarity < 0.3) continue;

    // Check if one negates the other
    const hasNegation = (text: string): boolean =>
      EN_NEGATION.test(text) || JP_NEGATION.test(text);
    const candidateHasNegation = hasNegation(normalizedCandidate);
    const existingHasNegation = hasNegation(normalizedExisting);

    // Contradiction: one affirms while the other negates similar content
    if (candidateHasNegation !== existingHasNegation && similarity >= 0.4) {
      contradictions.push(record.id);
    }
  }

  return contradictions;
}

/**
 * Character-level Jaccard similarity for CJK text where whitespace-delimited
 * tokenization does not work. Operates on Unicode code points.
 */
function charJaccardSimilarity(a: string, b: string): number {
  const setA = new Set([...a]);
  const setB = new Set([...b]);
  if (setA.size === 0 && setB.size === 0) return 0;
  let intersection = 0;
  for (const ch of setA) {
    if (setB.has(ch)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Lowercase, collapse whitespace, trim. */
function normalizeForComparison(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

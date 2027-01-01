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

/** Lowercase, collapse whitespace, trim. */
function normalizeForComparison(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { z } from "zod";
import { subjectGovernanceState } from "../../governance/chain.js";
import { LEARNING_INGEST_PRINCIPAL } from "../../learning/constants.js";
import { buildGeneralizationBasis, computeMinimalScope } from "../../learning/generalize.js";
import type { RiskAssessment } from "../../learning/risk.js";
import { detectLanguage, normalizeForMatching } from "../../retrieval/text.js";
import type { SchneeConfig } from "../../shared/config.js";
import { sha256 } from "../../shared/hash.js";
import type { classificationSchema, KnowledgeRecord } from "../../shared/schemas.js";

type Classification = z.infer<typeof classificationSchema>;

import { assertPersistableJson, atomicWriteJson } from "./atomic.js";
import {
  assertKnowledgeContentHash,
  computeKnowledgeArtifactDigest,
  computeKnowledgeManifestDigest,
  knowledgeRecordContentHash,
  readKnowledgeRecord,
} from "./knowledge.js";
import { knowledgeRecordPath } from "./paths.js";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Stable `kn_` id derived from a learning candidate id (idempotent ingest). */
export function knowledgeIdFromCandidate(candidateId: string): string {
  const hash = sha256(candidateId);
  let suffix = "";
  for (let i = 0; i < 26; i += 1) {
    const byte = Number.parseInt(hash.slice(i * 2, i * 2 + 2), 16) || 0;
    suffix += CROCKFORD[byte % 32];
  }
  return `kn_${suffix}`;
}

export interface WriteProposedLessonInput {
  cwd: string;
  config: SchneeConfig;
  scopeKey: string;
  candidateId: string;
  text: string;
  assessment: RiskAssessment;
  sourceEventIds: readonly string[];
  eventClassifications: readonly Classification[];
  tags: readonly string[];
  /** Attribution of the originating client/session for shared knowledge (SHR-002). */
  clientId?: string;
  sessionId?: string;
  /** Evidence file paths used for scope minimization (LEARN-084). */
  evidenceFiles?: readonly string[];
  now?: string;
}

export type ProposedWriteOutcome = "created" | "unchanged" | "skipped";

export interface WriteProposedLessonResult {
  knowledgeId: string;
  outcome: ProposedWriteOutcome;
  reason?: string;
}

function classificationForRecord(
  config: SchneeConfig,
  eventClassifications: readonly Classification[],
): Classification {
  const order: Classification[] = ["D0", "D1", "D2"];
  let maxIndex = order.indexOf(config.privacy.classification);
  for (const value of eventClassifications) {
    maxIndex = Math.max(maxIndex, order.indexOf(value));
  }
  return order[maxIndex] ?? "D1";
}

/** Pre-write gate: classification, scope, and secret-shaped content (GOV-007). */
export function assertLessonPersistAllowed(input: {
  config: SchneeConfig;
  scopeKey: string;
  text: string;
  eventClassifications: readonly Classification[];
}): void {
  if (!input.config.organizationId || !input.config.repositoryId) {
    throw new Error("organizationId and repositoryId are required to persist knowledge");
  }
  if (input.eventClassifications.some((value) => String(value) === "D3")) {
    throw new Error("D3 event classification cannot be written to Git memory");
  }
  const scopeFromConfig = `${input.config.organizationId}__${input.config.repositoryId}`;
  if (input.scopeKey !== scopeFromConfig) {
    throw new Error("scopeKey does not match configured repository scope");
  }
  assertPersistableJson({ statement: input.text, title: input.text.slice(0, 120) });
}

function existingRecordAtVersion(
  cwd: string,
  knowledgeId: string,
  version: number,
): KnowledgeRecord | null {
  const path = knowledgeRecordPath(cwd, "lesson", knowledgeId, version);
  if (!existsSync(path)) return null;
  return readKnowledgeRecord(path);
}

/**
 * Persists a lesson candidate as `proposed` in Git (no approval record).
 * Idempotent per candidate id; does not revive revoked subjects.
 */
export function writeProposedLessonFromCandidate(
  input: WriteProposedLessonInput,
): WriteProposedLessonResult {
  assertLessonPersistAllowed({
    config: input.config,
    scopeKey: input.scopeKey,
    text: input.text,
    eventClassifications: input.eventClassifications,
  });

  const knowledgeId = knowledgeIdFromCandidate(input.candidateId);
  const now = input.now ?? new Date().toISOString();
  const classification = classificationForRecord(input.config, input.eventClassifications);
  const language = detectLanguage(input.text);
  const orgId = input.config.organizationId as string;
  const repoId = input.config.repositoryId as string;
  const scope = computeMinimalScope(input.evidenceFiles ?? [], orgId, repoId);
  const generalizationBasis = buildGeneralizationBasis(scope, input.sourceEventIds.length);
  const bodyWithoutHash = {
    schemaVersion: 1 as const,
    id: knowledgeId,
    kind: "lesson" as const,
    scope,
    generatedBy: {
      principalId: LEARNING_INGEST_PRINCIPAL,
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
    },
    title: input.text.slice(0, 120),
    statement: input.text,
    confidence: 0.75,
    risk: input.assessment.risk,
    status: "proposed" as const,
    approvalEpoch: 0,
    version: 1,
    supersedes: [] as string[],
    related: [] as string[],
    contradicts: [] as string[],
    evidence: input.sourceEventIds.map((id) => ({ type: "event" as const, id })),
    durability: "persistent" as const,
    sourceEvents: [...input.sourceEventIds],
    text: {
      original: input.text,
      normalized: normalizeForMatching(input.text),
      language,
      spans: [],
      segments: [],
      translations: [],
      aliases: [],
      termRefs: [],
    },
    tags: [...input.tags],
    generalizationBasis,
    classification,
    createdAt: now,
    updatedAt: now,
  };
  const contentHash = knowledgeRecordContentHash(bodyWithoutHash);
  const artifactDigest = computeKnowledgeArtifactDigest({
    statement: bodyWithoutHash.statement,
    text: { normalized: normalizeForMatching(input.text) },
  });
  const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
    scopeKey: input.scopeKey,
    classification,
    risk: bodyWithoutHash.risk,
    appliesWhen: [],
    notAppliesWhen: [],
  });
  const governed = subjectGovernanceState(input.cwd, input.scopeKey, {
    type: "knowledge",
    id: knowledgeId,
    version: 1,
    contentHash,
    manifestDigest,
  });
  if (governed === "revoked") {
    return {
      knowledgeId,
      outcome: "skipped",
      reason: "subject revoked; ingest will not revive",
    };
  }
  const existing = existingRecordAtVersion(input.cwd, knowledgeId, 1);
  if (existing) {
    if (existing.status === "revoked") {
      return { knowledgeId, outcome: "skipped", reason: "record status revoked" };
    }
    if (existing.contentHash === contentHash && existing.status === "proposed") {
      return { knowledgeId, outcome: "unchanged", reason: "proposed record already present" };
    }
    if (existing.status === "active" && existing.approvalRef !== undefined) {
      return {
        knowledgeId,
        outcome: "skipped",
        reason: "active approved record exists; ingest will not overwrite",
      };
    }
  }

  const record: KnowledgeRecord = { ...bodyWithoutHash, contentHash };
  const path = knowledgeRecordPath(input.cwd, "lesson", knowledgeId, 1);
  mkdirSync(dirname(path), { recursive: true });
  atomicWriteJson(path, record);
  return { knowledgeId, outcome: "created" };
}

/** Test-only helper: read back a proposed record when hash is valid. */
export function readProposedLessonForTest(cwd: string, knowledgeId: string): KnowledgeRecord {
  const record = existingRecordAtVersion(cwd, knowledgeId, 1);
  if (!record) throw new Error(`missing knowledge ${knowledgeId}`);
  assertKnowledgeContentHash(record);
  return record;
}

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { appendApprovalRecord } from "../../governance/chain.js";
import { detectLanguage, normalizeForMatching } from "../../retrieval/text.js";
import type { SchneeConfig } from "../../shared/config.js";
import { sha256 } from "../../shared/hash.js";
import type { KnowledgeRecord } from "../../shared/schemas.js";
import { atomicWriteJson } from "./atomic.js";
import { knowledgeRecordContentHash } from "./knowledge.js";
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

export interface WriteApprovedLessonInput {
  cwd: string;
  config: SchneeConfig;
  scopeKey: string;
  candidateId: string;
  text: string;
  sourceEventIds: readonly string[];
  tags: readonly string[];
  now?: string;
}

/**
 * Persists an R0 lesson to Git with a local governance approval, then returns
 * the record id. Does not run `sync` (caller runs index reconciliation).
 */
export function writeAutoApprovedLesson(input: WriteApprovedLessonInput): string {
  if (!input.config.organizationId || !input.config.repositoryId) {
    throw new Error("organizationId and repositoryId are required to persist knowledge");
  }
  const now = input.now ?? new Date().toISOString();
  const knowledgeId = knowledgeIdFromCandidate(input.candidateId);
  const language = detectLanguage(input.text);
  const bodyWithoutHash = {
    schemaVersion: 1 as const,
    id: knowledgeId,
    kind: "lesson" as const,
    scope: {
      level: "repository" as const,
      orgId: input.config.organizationId,
      repoId: input.config.repositoryId,
    },
    generatedBy: { principalId: "pr_local_operator" },
    title: input.text.slice(0, 120),
    statement: input.text,
    confidence: 0.75,
    risk: "R0" as const,
    status: "active" as const,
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
    classification: input.config.privacy.classification,
    createdAt: now,
    updatedAt: now,
  };
  const artifactHash = knowledgeRecordContentHash(bodyWithoutHash);
  const manifestDigest = artifactHash;
  const approval = appendApprovalRecord(input.cwd, {
    schemaVersion: 1,
    subject: {
      type: "knowledge",
      id: knowledgeId,
      version: 1,
      contentHash: artifactHash,
      manifestDigest,
    },
    approvalEpoch: 0,
    decision: "approved",
    risk: "R0",
    approver: {
      type: "human",
      id: "local-operator",
      principalId: "pr_local_operator",
      role: "owner",
      requestedRole: "owner",
    },
    rationale: "R0 deterministic lesson auto-approved for local operator",
    evidence: [],
    createdAt: now,
    expiresAt: new Date(Date.parse(now) + 365 * 86_400_000).toISOString(),
    scopeKey: input.scopeKey,
  });
  const record: KnowledgeRecord = {
    ...bodyWithoutHash,
    contentHash: artifactHash,
    approvalRef: approval.id,
  };
  const path = knowledgeRecordPath(input.cwd, "lesson", knowledgeId, 1);
  mkdirSync(dirname(path), { recursive: true });
  atomicWriteJson(path, record);
  return knowledgeId;
}

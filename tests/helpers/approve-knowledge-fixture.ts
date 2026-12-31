import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { appendApprovalRecord } from "../../src/governance/chain.js";
import { advanceGovernanceWatermark } from "../../src/governance/watermark.js";
import { atomicWriteJson } from "../../src/memory/git/atomic.js";
import {
  computeKnowledgeArtifactDigest,
  computeKnowledgeManifestDigest,
  knowledgeRecordContentHash,
} from "../../src/memory/git/knowledge.js";
import { knowledgeRecordPath } from "../../src/memory/git/paths.js";
import type { KnowledgeRecord } from "../../src/shared/schemas.js";

export interface ActivateKnowledgeWithApprovalInput {
  cwd: string;
  scopeKey: string;
  record: KnowledgeRecord;
  approver?: { type: "human" | "agent" | "policy"; principalId: string };
  approvalEpoch?: number;
  expiresAt?: string;
  now?: string;
  advanceWatermark?: boolean;
}

/** Simulates an approval path for integration tests (not used in ingest). */
export function activateKnowledgeWithApproval(
  input: ActivateKnowledgeWithApprovalInput,
): KnowledgeRecord {
  const now = input.now ?? "2026-12-18T12:00:00.000Z";
  const approver = input.approver ?? { type: "human", principalId: "pr_test_reviewer" };
  const { contentHash: _oldHash, approvalRef: _oldRef, ...base } = input.record;
  const bodyWithoutHash = {
    ...base,
    status: "active" as const,
    updatedAt: now,
  };
  const contentHash = knowledgeRecordContentHash(bodyWithoutHash);
  const artifactDigest = computeKnowledgeArtifactDigest({
    statement: bodyWithoutHash.statement,
    text: { normalized: bodyWithoutHash.text.normalized },
  });
  const scopeKey = input.scopeKey;
  const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
    scopeKey,
    classification: bodyWithoutHash.classification,
    risk: bodyWithoutHash.risk,
    appliesWhen: bodyWithoutHash.applicability?.appliesWhen ?? [],
    notAppliesWhen: bodyWithoutHash.applicability?.notAppliesWhen ?? [],
  });
  const approval = appendApprovalRecord(input.cwd, {
    schemaVersion: 1,
    subject: {
      type: "knowledge",
      id: input.record.id,
      version: input.record.version,
      contentHash,
      manifestDigest,
    },
    approvalEpoch: input.approvalEpoch ?? 0,
    decision: "approved",
    risk: input.record.risk,
    approver: {
      type: approver.type,
      id: "integration-reviewer",
      principalId: approver.principalId,
      role: "owner",
      requestedRole: "owner",
    },
    rationale: "integration test approval",
    evidence: [],
    createdAt: now,
    expiresAt: input.expiresAt ?? "2099-01-01T00:00:00.000Z",
    scopeKey: input.scopeKey,
    ...(input.record.risk === "R2"
      ? { humanProofRef: "hap_00000000000000000000000001" as const }
      : {}),
  });
  const active: KnowledgeRecord = {
    ...bodyWithoutHash,
    contentHash,
    approvalRef: approval.id,
  };
  const path = knowledgeRecordPath(
    input.cwd,
    input.record.kind,
    input.record.id,
    input.record.version,
  );
  mkdirSync(join(path, ".."), { recursive: true });
  atomicWriteJson(path, active);
  if (input.advanceWatermark !== false) {
    advanceGovernanceWatermark(input.cwd, input.scopeKey);
  }
  return active;
}

/** Convenience wrapper for the common human-approval case. */
export function activateKnowledgeWithHumanApproval(input: {
  cwd: string;
  scopeKey: string;
  record: KnowledgeRecord;
  approverPrincipal?: string;
  now?: string;
  advanceWatermark?: boolean;
}): KnowledgeRecord {
  return activateKnowledgeWithApproval({
    ...input,
    approver: { type: "human", principalId: input.approverPrincipal ?? "pr_test_reviewer" },
  });
}

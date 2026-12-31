import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../../src/cli/commands/init.js";
import { appendApprovalRecord, appendRevocationRecord } from "../../src/governance/chain.js";
import { advanceGovernanceWatermark } from "../../src/governance/watermark.js";
import { atomicWriteJson } from "../../src/memory/git/atomic.js";
import {
  computeKnowledgeArtifactDigest,
  computeKnowledgeManifestDigest,
  knowledgeRecordContentHash,
} from "../../src/memory/git/knowledge.js";
import { knowledgeRecordPath } from "../../src/memory/git/paths.js";
import { syncGitKnowledgeToIndex } from "../../src/memory/git/sync.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { loadConfig } from "../../src/shared/config.js";

let dir: string | undefined;

const SCOPE = "Lamy210__SchneeLearning";
const KN_ID = "kn_00000000000000000000000020";

function makeBody() {
  return {
    schemaVersion: 1 as const,
    id: KN_ID,
    kind: "lesson" as const,
    scope: { level: "repository" as const, orgId: "Lamy210", repoId: "SchneeLearning" },
    generatedBy: { principalId: "pr_local" },
    title: "Partial write lesson",
    statement: "Approval before file should be detected as unapplied.",
    confidence: 0.9,
    risk: "R0" as const,
    status: "active" as const,
    approvalEpoch: 0,
    version: 1,
    evidence: [{ type: "event" as const, id: "ev_00000000000000000000000021" }],
    durability: "persistent" as const,
    sourceEvents: [],
    supersedes: [],
    related: [],
    contradicts: [],
    text: {
      original: "Approval before file should be detected as unapplied.",
      normalized: "approval before file should be detected as unapplied.",
      language: "en" as const,
      spans: [],
      segments: [],
      translations: [],
      aliases: [],
      termRefs: [],
    },
    tags: ["partial"],
    createdAt: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-12-31T00:00:00.000Z",
    classification: "D1" as const,
  };
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("GOV-005 partial write detection", () => {
  it("reports approval without knowledge file as approvedUnapplied", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-partial-"));
    runInit({ cwd: dir });

    const body = makeBody();
    const ch = knowledgeRecordContentHash(body);
    const artifactDigest = computeKnowledgeArtifactDigest({
      statement: body.statement,
      text: { normalized: body.text.normalized },
    });
    const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
      scopeKey: SCOPE,
      classification: body.classification,
      risk: body.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });

    appendApprovalRecord(dir, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: KN_ID, version: 1, contentHash: ch, manifestDigest },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R0",
      approver: {
        type: "human",
        id: "h1",
        principalId: "pr_local",
        role: "owner",
        requestedRole: "owner",
      },
      rationale: "test",
      evidence: [],
      createdAt: "2026-12-31T00:00:00.000Z",
      expiresAt: "2027-12-31T00:00:00.000Z",
      scopeKey: SCOPE,
    });
    advanceGovernanceWatermark(dir, SCOPE);

    const dbPath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir);
    const engine = new SearchEngine(db, config.retrieval.weights);

    const result = syncGitKnowledgeToIndex(db, engine, {
      cwd: dir,
      rebuild: true,
      scopeKey: SCOPE,
    });
    expect(result.approvedUnapplied).toHaveLength(1);
    expect(result.approvedUnapplied[0]).toEqual(
      expect.objectContaining({ id: KN_ID, version: 1, contentHash: ch }),
    );
    expect(result.indexedActive).toBe(0);
    db.close();
  });

  it("is idempotent across repeated syncs", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-partial-idem-"));
    runInit({ cwd: dir });

    const body = makeBody();
    const ch = knowledgeRecordContentHash(body);
    const artifactDigest = computeKnowledgeArtifactDigest({
      statement: body.statement,
      text: { normalized: body.text.normalized },
    });
    const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
      scopeKey: SCOPE,
      classification: body.classification,
      risk: body.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });

    appendApprovalRecord(dir, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: KN_ID, version: 1, contentHash: ch, manifestDigest },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R0",
      approver: {
        type: "human",
        id: "h1",
        principalId: "pr_local",
        role: "owner",
        requestedRole: "owner",
      },
      rationale: "test",
      evidence: [],
      createdAt: "2026-12-31T00:00:00.000Z",
      expiresAt: "2027-12-31T00:00:00.000Z",
      scopeKey: SCOPE,
    });
    advanceGovernanceWatermark(dir, SCOPE);

    const dbPath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir);
    const engine = new SearchEngine(db, config.retrieval.weights);

    const first = syncGitKnowledgeToIndex(db, engine, { cwd: dir, scopeKey: SCOPE });
    const second = syncGitKnowledgeToIndex(db, engine, { cwd: dir, scopeKey: SCOPE });
    expect(first.approvedUnapplied).toHaveLength(1);
    expect(second.approvedUnapplied).toHaveLength(1);
    expect(first.approvedUnapplied[0]?.approvalId).toBe(second.approvedUnapplied[0]?.approvalId);
    db.close();
  });

  it("clears approvedUnapplied once the knowledge file appears", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-partial-heal-"));
    runInit({ cwd: dir });

    const body = makeBody();
    const ch = knowledgeRecordContentHash(body);
    const artifactDigest = computeKnowledgeArtifactDigest({
      statement: body.statement,
      text: { normalized: body.text.normalized },
    });
    const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
      scopeKey: SCOPE,
      classification: body.classification,
      risk: body.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });

    const approval = appendApprovalRecord(dir, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: KN_ID, version: 1, contentHash: ch, manifestDigest },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R0",
      approver: {
        type: "human",
        id: "h1",
        principalId: "pr_local",
        role: "owner",
        requestedRole: "owner",
      },
      rationale: "test",
      evidence: [],
      createdAt: "2026-12-31T00:00:00.000Z",
      expiresAt: "2027-12-31T00:00:00.000Z",
      scopeKey: SCOPE,
    });
    advanceGovernanceWatermark(dir, SCOPE);

    const dbPath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir);
    const engine = new SearchEngine(db, config.retrieval.weights);

    // First sync: unapplied.
    const before = syncGitKnowledgeToIndex(db, engine, { cwd: dir, scopeKey: SCOPE });
    expect(before.approvedUnapplied).toHaveLength(1);

    // Write the knowledge file with matching contentHash.
    const record = { ...body, contentHash: ch, approvalRef: approval.id };
    const path = knowledgeRecordPath(dir, "lesson", KN_ID, 1);
    mkdirSync(join(path, ".."), { recursive: true });
    atomicWriteJson(path, record);

    // Second sync: resolved.
    const after = syncGitKnowledgeToIndex(db, engine, { cwd: dir, scopeKey: SCOPE });
    expect(after.approvedUnapplied).toHaveLength(0);
    expect(after.indexedActive).toBe(1);
    db.close();
  });

  it("excludes revoked approvals from approvedUnapplied (GOV-004)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-partial-rev-"));
    runInit({ cwd: dir });

    const body = makeBody();
    const ch = knowledgeRecordContentHash(body);
    const artifactDigest = computeKnowledgeArtifactDigest({
      statement: body.statement,
      text: { normalized: body.text.normalized },
    });
    const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
      scopeKey: SCOPE,
      classification: body.classification,
      risk: body.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });

    appendApprovalRecord(dir, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: KN_ID, version: 1, contentHash: ch, manifestDigest },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R0",
      approver: {
        type: "human",
        id: "h1",
        principalId: "pr_local",
        role: "owner",
        requestedRole: "owner",
      },
      rationale: "test",
      evidence: [],
      createdAt: "2026-12-31T00:00:00.000Z",
      expiresAt: "2027-12-31T00:00:00.000Z",
      scopeKey: SCOPE,
    });
    appendRevocationRecord(dir, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: KN_ID, version: 1 },
      reasonCode: "incorrect",
      reason: "wrong data",
      revokedBy: { type: "human", id: "h1", principalId: "pr_local" },
      createdAt: "2026-12-31T00:01:00.000Z",
      scopeKey: SCOPE,
    });
    advanceGovernanceWatermark(dir, SCOPE);

    const dbPath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir);
    const engine = new SearchEngine(db, config.retrieval.weights);

    const result = syncGitKnowledgeToIndex(db, engine, { cwd: dir, scopeKey: SCOPE });
    expect(result.approvedUnapplied).toHaveLength(0);
    db.close();
  });

  it("excludes expired approvals from approvedUnapplied", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-partial-exp-"));
    runInit({ cwd: dir });

    const body = makeBody();
    const ch = knowledgeRecordContentHash(body);
    const artifactDigest = computeKnowledgeArtifactDigest({
      statement: body.statement,
      text: { normalized: body.text.normalized },
    });
    const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
      scopeKey: SCOPE,
      classification: body.classification,
      risk: body.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });

    appendApprovalRecord(dir, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: KN_ID, version: 1, contentHash: ch, manifestDigest },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R0",
      approver: {
        type: "human",
        id: "h1",
        principalId: "pr_local",
        role: "owner",
        requestedRole: "owner",
      },
      rationale: "test",
      evidence: [],
      createdAt: "2025-01-01T00:00:00.000Z",
      expiresAt: "2025-06-01T00:00:00.000Z", // Already expired.
      scopeKey: SCOPE,
    });
    advanceGovernanceWatermark(dir, SCOPE);

    const dbPath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir);
    const engine = new SearchEngine(db, config.retrieval.weights);

    const result = syncGitKnowledgeToIndex(db, engine, { cwd: dir, scopeKey: SCOPE });
    expect(result.approvedUnapplied).toHaveLength(0);
    db.close();
  });

  it("excludes rejected decisions from approvedUnapplied", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-partial-rej-"));
    runInit({ cwd: dir });

    const body = makeBody();
    const ch = knowledgeRecordContentHash(body);
    const artifactDigest = computeKnowledgeArtifactDigest({
      statement: body.statement,
      text: { normalized: body.text.normalized },
    });
    const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
      scopeKey: SCOPE,
      classification: body.classification,
      risk: body.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });

    appendApprovalRecord(dir, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: KN_ID, version: 1, contentHash: ch, manifestDigest },
      approvalEpoch: 0,
      decision: "rejected",
      risk: "R0",
      approver: {
        type: "human",
        id: "h1",
        principalId: "pr_local",
        role: "owner",
        requestedRole: "owner",
      },
      rationale: "not good enough",
      evidence: [],
      createdAt: "2026-12-31T00:00:00.000Z",
      expiresAt: "2027-12-31T00:00:00.000Z",
      scopeKey: SCOPE,
    });
    advanceGovernanceWatermark(dir, SCOPE);

    const dbPath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir);
    const engine = new SearchEngine(db, config.retrieval.weights);

    const result = syncGitKnowledgeToIndex(db, engine, { cwd: dir, scopeKey: SCOPE });
    expect(result.approvedUnapplied).toHaveLength(0);
    db.close();
  });
});

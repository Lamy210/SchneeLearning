import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { knowledgeRecordContentHash } from "../../src/memory/git/knowledge.js";
import { knowledgeRecordPath } from "../../src/memory/git/paths.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { newId } from "../../src/shared/ids.js";
import { type KnowledgeRecord, knowledgeRecordSchema } from "../../src/shared/schemas.js";
import { SharedKnowledgeCache } from "../../src/sharing/cache.js";
import { syncSharedKnowledgeFromGit } from "../../src/sharing/git-sync.js";
import type { SharedRecord } from "../../src/sharing/records.js";
import { type SyncRecord, syncRecordFromKnowledge } from "../../src/sharing/sync.js";
import { activateKnowledgeWithApproval } from "../helpers/approve-knowledge-fixture.js";

const NOW = "2026-12-19T00:00:00.000Z";
const SCOPE = "org-a__repo-a";
const FOREIGN = "org-b__repo-b";

function knowledge(overrides: Partial<KnowledgeRecord> = {}): KnowledgeRecord {
  const parsed = knowledgeRecordSchema.parse({
    schemaVersion: 1,
    id: newId("kn"),
    kind: "lesson",
    scope: { level: "repository", orgId: "org-a", repoId: "repo-a" },
    generatedBy: { principalId: "agent-1" },
    title: "キャッシュキーの変更",
    statement: "キャッシュキーを変えたら古いエントリの削除方法を文書化する。",
    confidence: 0.7,
    risk: "R1",
    status: "proposed",
    approvalEpoch: 0,
    version: 1,
    evidence: [{ type: "test", id: "test-1" }],
    durability: "persistent",
    text: {
      original: "キャッシュキーを変えたら古いエントリの削除方法を文書化する。",
      normalized: "キャッシュキーを変えたら古いエントリの削除方法を文書化する。",
      language: "ja",
    },
    createdAt: NOW,
    updatedAt: NOW,
    classification: "D1",
    contentHash: "a".repeat(64),
    ...overrides,
  });
  return { ...parsed, contentHash: knowledgeRecordContentHash(parsed) };
}

function shared(record: KnowledgeRecord, client = "claude-code"): SharedRecord {
  return {
    schemaVersion: 1,
    record: syncRecordFromKnowledge(record),
    attribution: { client, at: NOW },
  };
}

describe("shared cache ↔ Git canonical sync", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "schnee-shared-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeKnowledge(record: KnowledgeRecord): string {
    const path = knowledgeRecordPath(dir, record.kind, record.id, record.version);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(record, null, 2));
    return path;
  }

  function database(path = ":memory:") {
    const db = openDatabase(path);
    migrate(db);
    return db;
  }

  it("imports Claude Code knowledge into the OpenCode cache with attribution and scope enforcement", () => {
    const produced = knowledge({
      generatedBy: { principalId: "agent-cc", sessionId: "ses_cc", clientId: "claude-code" },
    });
    const foreign = knowledge({
      scope: { level: "repository", orgId: "org-b", repoId: "repo-b" },
    });
    writeKnowledge(produced);
    writeKnowledge(foreign);

    const db = database();
    const cache = new SharedKnowledgeCache(db, () => NOW);
    const result = syncSharedKnowledgeFromGit(cache, dir, {
      client: "opencode",
      policy: { allowedScopeKeys: [SCOPE, FOREIGN] },
    });
    expect(result.scanned).toBe(2);
    expect(result.imported).toBe(2);
    expect(result.errors).toEqual([]);

    // Attribution survives the hop and names both producer and agent (SHR-002).
    expect(cache.attribution(produced.id)).toEqual({
      client: "claude-code",
      at: NOW,
      sessionId: "ses_cc",
      agentId: "agent-cc",
    });
    // The cache may hold several scopes, but reads are scoped (SHR-003).
    expect(cache.visible([SCOPE]).map((record) => record.id)).toEqual([produced.id]);

    // Re-running is idempotent.
    const again = syncSharedKnowledgeFromGit(cache, dir, {
      client: "opencode",
      policy: { allowedScopeKeys: [SCOPE, FOREIGN] },
    });
    expect(again.imported).toBe(0);
    expect(again.duplicates).toBe(2);

    // Sharing is opt-in: a scope outside the policy is never mirrored.
    const policyDb = database();
    const policyCache = new SharedKnowledgeCache(policyDb, () => NOW);
    const refused = syncSharedKnowledgeFromGit(policyCache, dir, {
      client: "opencode",
      policy: { allowedScopeKeys: [SCOPE] },
    });
    expect(refused.imported).toBe(1);
    expect(refused.skipped).toEqual([
      expect.objectContaining({ reason: expect.stringContaining("scope-refused") }),
    ]);
    policyDb.close();
    db.close();
  });

  it("round-trips an OpenCode staged record into the Claude Code cache", () => {
    const opencodeDb = database();
    const claudeDb = database();
    const opencode = new SharedKnowledgeCache(opencodeDb, () => NOW);
    const claude = new SharedKnowledgeCache(claudeDb, () => NOW);

    const record = knowledge({ generatedBy: { principalId: "agent-oc", clientId: "opencode" } });
    const sharedRecord: SharedRecord = {
      schemaVersion: 1,
      record: syncRecordFromKnowledge(record),
      attribution: { client: "opencode", at: NOW, sessionId: "ses_oc", agentId: "agent-oc" },
    };
    expect(opencode.stage(sharedRecord)).toEqual({ queued: true });
    expect(opencode.stage(sharedRecord)).toEqual({ queued: false, reason: "already-queued" });

    // Records stay queued until the receiver acknowledges them.
    const sent = opencode.pending();
    expect(sent).toEqual([sharedRecord]);
    opencode.markSent(sent);
    opencode.markSent(sent); // idempotent
    expect(opencode.pending()).toEqual([]);
    // Re-staging an acknowledged record does not resend it.
    expect(opencode.stage(sharedRecord)).toEqual({ queued: false, reason: "already-sent" });

    claude.receive(sent);
    expect(claude.attribution(record.id)).toEqual(sharedRecord.attribution);
    opencodeDb.close();
    claudeDb.close();
  });

  it("persists the mirror, held conflicts with attribution, and the outbox across restarts", () => {
    const dbPath = join(dir, "cache.db");
    const db = database(dbPath);
    const cache = new SharedKnowledgeCache(db, () => NOW);

    const base = knowledge();
    const updated = knowledge({ id: base.id, version: 2, updatedAt: NOW });
    // Same id/time/version/trust but different content: the resolver must hold both.
    const held = knowledge({ id: base.id, version: 2, updatedAt: NOW, statement: "別の主張。" });

    expect(cache.receive([shared(base), shared(updated)]).applied).toHaveLength(2);
    const conflict = cache.receive([shared(held)]);
    expect(conflict.conflicts).toEqual([expect.objectContaining({ key: base.id, held: true })]);

    const queued = knowledge();
    expect(cache.stage(shared(queued)).queued).toBe(true);
    db.close();

    // A new process sees the same mirror, the held pair and the offline queue.
    const reopened = database(dbPath);
    const again = new SharedKnowledgeCache(reopened, () => NOW);
    expect(again.records().map((record) => record.version)).toEqual([2]);
    expect(again.held()).toHaveLength(2);
    expect(again.held()[0]?.reason).toContain("unresolved");
    expect(again.held().map((entry) => entry.attribution.client)).toEqual([
      "claude-code",
      "claude-code",
    ]);
    expect(again.pending().map((entry) => entry.record.id)).toEqual([queued.id]);

    // A resolved key prunes its stale held pairs; discard drops a refused record.
    const winner = knowledge({ id: base.id, version: 3, updatedAt: "2026-12-20T00:00:00.000Z" });
    again.receive([shared(winner)]);
    expect(again.held()).toEqual([]);
    again.discard(again.pending());
    expect(again.pending()).toEqual([]);
    reopened.close();
  });

  it("enforces the share scope policy on receive and stage", () => {
    const db = database();
    const cache = new SharedKnowledgeCache(db, () => NOW, { allowedScopeKeys: [SCOPE] });
    const personal = knowledge({ scope: { level: "personal", ownerId: "user-a" } });
    const session = knowledge({
      scope: { level: "session", sessionId: "ses_1", expiresAt: "2027-01-01T00:00:00.000Z" },
    });

    expect(cache.stage(shared(personal))).toEqual({ queued: false, reason: "scope-refused" });
    expect(cache.stage(shared(session))).toEqual({ queued: false, reason: "scope-refused" });
    const received = cache.receive([shared(personal), shared(session), shared(knowledge())]);
    expect(received.applied).toHaveLength(1);
    expect(received.refused.map((entry) => entry.reason)).toEqual([
      "scope-refused: personal-without-consent",
      "scope-refused: session-scope",
    ]);
    db.close();
  });

  it("never mirrors D2 knowledge without human approval", () => {
    writeKnowledge(knowledge({ classification: "D2" }));
    const db = database();
    const cache = new SharedKnowledgeCache(db, () => NOW);
    const result = syncSharedKnowledgeFromGit(cache, dir, {
      client: "opencode",
      policy: { allowedScopeKeys: [SCOPE] },
    });
    expect(result.imported).toBe(0);
    expect(result.skipped).toEqual([
      expect.objectContaining({ reason: expect.stringContaining("classification-refused") }),
    ]);
    expect(cache.records()).toEqual([]);
    db.close();
  });

  it("mirrors D2 only with a governed human approval", () => {
    const active = activateKnowledgeWithApproval({
      cwd: dir,
      scopeKey: SCOPE,
      record: knowledge({ classification: "D2" }),
    });
    const db = database();
    const cache = new SharedKnowledgeCache(db, () => NOW);
    const result = syncSharedKnowledgeFromGit(cache, dir, {
      client: "opencode",
      policy: { allowedScopeKeys: [SCOPE] },
    });
    expect(result.imported).toBe(1);
    expect(cache.attribution(active.id)).toEqual(
      expect.objectContaining({ approverId: "pr_test_reviewer" }),
    );
    db.close();
  });

  it("refuses D2 approved by an agent, expired or epoch-mismatched", () => {
    const agentApproved = activateKnowledgeWithApproval({
      cwd: dir,
      scopeKey: SCOPE,
      record: knowledge({ classification: "D2" }),
      approver: { type: "agent", principalId: "agent-1" },
    });
    const expired = activateKnowledgeWithApproval({
      cwd: dir,
      scopeKey: SCOPE,
      record: knowledge({ classification: "D2" }),
      expiresAt: "2026-12-18T00:00:00.000Z",
    });
    const epochMismatch = activateKnowledgeWithApproval({
      cwd: dir,
      scopeKey: SCOPE,
      record: knowledge({ classification: "D2" }),
      approvalEpoch: 1,
    });
    const db = database();
    const cache = new SharedKnowledgeCache(db, () => NOW);
    const result = syncSharedKnowledgeFromGit(cache, dir, {
      client: "opencode",
      policy: { allowedScopeKeys: [SCOPE] },
    });
    expect(result.imported).toBe(0);
    expect(result.skipped.map((entry) => entry.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("d2-record-not-active-governed"),
        expect.stringContaining("d2-approver-not-human"),
        expect.stringContaining("d2-approval-epoch-mismatch"),
      ]),
    );
    for (const record of [agentApproved, expired, epochMismatch]) {
      expect(cache.records().map((item) => item.id)).not.toContain(record.id);
    }
    db.close();
  });

  it("refuses D2 on cache receive and stage without an approver", () => {
    const db = database();
    const cache = new SharedKnowledgeCache(db, () => NOW);
    const d2 = shared(knowledge({ classification: "D2" }));
    expect(cache.stage(d2)).toEqual({ queued: false, reason: "classification-refused" });
    const received = cache.receive([d2]);
    expect(received.applied).toEqual([]);
    expect(received.refused).toEqual([
      { key: d2.record.id, reason: "classification-refused: d2-without-human-approval" },
    ]);
    const withApprover = {
      ...d2,
      attribution: { ...d2.attribution, approverId: "user-1" },
    };
    expect(cache.stage(withApprover)).toEqual({ queued: true });

    // Governance records carry no classification and must keep flowing (SEC-INV-010).
    const revocation: SyncRecord = {
      kind: "revocation",
      id: "rv_test",
      version: 1,
      contentHash: "b".repeat(64),
      scopeKey: SCOPE,
      status: "active",
      trust: "T1",
      updatedAt: NOW,
      payload: { subject: { type: "knowledge", id: d2.record.id }, reason: "revoked" },
    };
    const governance = {
      schemaVersion: 1 as const,
      record: revocation,
      attribution: { client: "claude-code", at: NOW },
    };
    expect(cache.stage(governance)).toEqual({ queued: true });
    expect(cache.receive([governance]).applied).toHaveLength(1);
    db.close();
  });

  it("never returns revoked, superseded or expired records to search", () => {
    const db = database();
    const cache = new SharedKnowledgeCache(db, () => NOW);
    const active = knowledge({ status: "active" });
    const revoked = knowledge({ status: "revoked" });
    const expired = knowledge({ status: "active", expiresAt: "2026-12-18T00:00:00.000Z" });
    cache.receive([shared(active), shared(revoked), shared(expired)]);

    expect(cache.visible([SCOPE])).toHaveLength(3);
    expect(cache.searchable([SCOPE], NOW).map((record) => record.id)).toEqual([active.id]);
    db.close();
  });
});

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
import { syncRecordFromKnowledge } from "../../src/sharing/sync.js";

const NOW = "2026-12-19T00:00:00.000Z";
const SCOPE = "org-a__repo-a";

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
    const result = syncSharedKnowledgeFromGit(cache, dir, { client: "opencode" });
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
    const again = syncSharedKnowledgeFromGit(cache, dir, { client: "opencode" });
    expect(again.imported).toBe(0);
    expect(again.duplicates).toBe(2);

    // An explicit share policy refuses foreign scopes at import time.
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
    const shared: SharedRecord = {
      schemaVersion: 1,
      record: syncRecordFromKnowledge(record),
      attribution: { client: "opencode", at: NOW, agentId: "agent-oc" },
    };
    expect(opencode.stage(shared)).toEqual({ queued: true });
    expect(opencode.stage(shared)).toEqual({ queued: false, reason: "already-queued" });

    // Records stay queued until the receiver acknowledges them.
    const sent = opencode.pending();
    expect(sent).toEqual([shared]);
    opencode.markSent(sent);
    opencode.markSent(sent); // idempotent
    expect(opencode.pending()).toEqual([]);

    claude.receive(sent);
    expect(claude.attribution(record.id)).toEqual({
      client: "opencode",
      at: NOW,
      agentId: "agent-oc",
    });
    opencodeDb.close();
    claudeDb.close();
  });

  it("persists the mirror and held conflicts across restarts", () => {
    const dbPath = join(dir, "cache.db");
    const db = database(dbPath);
    const cache = new SharedKnowledgeCache(db, () => NOW);

    const base = knowledge({ status: "proposed" });
    const updated = knowledge({ id: base.id, version: 2, updatedAt: NOW });
    // Same id/time/version/trust but different content: the resolver must hold both.
    const held = knowledge({ id: base.id, version: 2, updatedAt: NOW, statement: "別の主張。" });
    const shared = (record: KnowledgeRecord): SharedRecord => ({
      schemaVersion: 1,
      record: syncRecordFromKnowledge(record),
      attribution: { client: "claude-code", at: NOW },
    });

    const first = cache.receive([shared(base), shared(updated)]);
    expect(first.applied).toHaveLength(2); // second wins as the later version
    const conflict = cache.receive([shared(held)]);
    expect(conflict.conflicts).toEqual([expect.objectContaining({ key: base.id, held: true })]);
    db.close();

    // A new process sees the same mirror and the held pair.
    const reopened = database(dbPath);
    const again = new SharedKnowledgeCache(reopened, () => NOW);
    expect(again.records().map((record) => record.version)).toEqual([2]);
    expect(again.held()).toHaveLength(2);
    expect(again.held()[0]?.reason).toContain("unresolved");
    reopened.close();
  });
});

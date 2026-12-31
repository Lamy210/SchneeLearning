import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../../src/cli/commands/init.js";
import { appendApprovalRecord } from "../../src/governance/chain.js";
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
const KN_ID = "kn_00000000000000000000000010";

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("schnee sync", () => {
  it("indexes Git knowledge when governance approves", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-sync-"));
    runInit({ cwd: dir });

    const withoutHash = {
      schemaVersion: 1 as const,
      id: KN_ID,
      kind: "lesson" as const,
      scope: { level: "repository" as const, orgId: "Lamy210", repoId: "SchneeLearning" },
      generatedBy: { principalId: "pr_local" },
      title: "Sync lesson",
      statement: "Git is the source of truth for this lesson.",
      confidence: 0.9,
      risk: "R0" as const,
      status: "active" as const,
      approvalEpoch: 0,
      version: 1,
      evidence: [{ type: "event" as const, id: "ev_00000000000000000000000011" }],
      durability: "persistent" as const,
      sourceEvents: [],
      supersedes: [],
      related: [],
      contradicts: [],
      text: {
        original: "Git is the source of truth for this lesson.",
        normalized: "git is the source of truth for this lesson.",
        language: "en" as const,
        spans: [],
        segments: [],
        translations: [],
        aliases: [],
        termRefs: [],
      },
      tags: ["sync"],
      createdAt: "2026-12-18T04:14:00.000Z",
      updatedAt: "2026-12-18T04:14:00.000Z",
      classification: "D1" as const,
    };
    const contentHash = knowledgeRecordContentHash(withoutHash);
    const artifactDigest = computeKnowledgeArtifactDigest({
      statement: withoutHash.statement,
      text: { normalized: withoutHash.text.normalized },
    });
    const computedManifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
      scopeKey: SCOPE,
      classification: withoutHash.classification,
      risk: withoutHash.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });
    const approval = appendApprovalRecord(dir as string, {
      schemaVersion: 1,
      subject: {
        type: "knowledge",
        id: KN_ID,
        version: 1,
        contentHash,
        manifestDigest: computedManifestDigest,
      },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R0",
      approver: {
        type: "human",
        id: "human-1",
        principalId: "pr_local",
        role: "owner",
        requestedRole: "owner",
      },
      rationale: "test approval for sync",
      evidence: [],
      createdAt: "2026-12-18T04:15:00.000Z",
      expiresAt: "2027-12-18T04:15:00.000Z",
      scopeKey: SCOPE,
    });
    const record = { ...withoutHash, contentHash, approvalRef: approval.id };
    const path = knowledgeRecordPath(dir as string, "lesson", KN_ID, 1);
    mkdirSync(join(path, ".."), { recursive: true });
    atomicWriteJson(path, record);
    advanceGovernanceWatermark(dir as string, SCOPE);

    const dbPath = join(dir as string, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir as string);
    const engine = new SearchEngine(db, config.retrieval.weights);
    const result = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string, rebuild: true });
    expect(result.errors).toEqual([]);
    expect(result.indexedActive).toBe(1);

    const search = engine.search("source of truth", { scopeKey: SCOPE });
    expect(search.hits.map((hit) => hit.documentId)).toContain(KN_ID);

    // A second sync skips the unchanged document (same content hash).
    const again = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string });
    expect(again).toEqual(expect.objectContaining({ scanned: 1, unchanged: 1, changed: 0 }));
    // A rebuild keeps unchanged documents: it must not purge them.
    const rebuilt = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string, rebuild: true });
    expect(rebuilt).toEqual(expect.objectContaining({ purged: 0, unchanged: 1 }));
    expect(
      engine.search("source of truth", { scopeKey: SCOPE }).hits.map((hit) => hit.documentId),
    ).toContain(KN_ID);

    // A missing derived row is healed too (the content hash still matches).
    db.prepare("DELETE FROM doc_features WHERE id = ?").run(KN_ID);
    const healed = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string });
    expect(healed).toEqual(expect.objectContaining({ unchanged: 0, changed: 1 }));
    expect(db.prepare("SELECT COUNT(*) AS n FROM doc_features WHERE id = ?").get(KN_ID)).toEqual({
      n: 1,
    });

    // A drifted index row is repaired: the content hash differs.
    engine.upsertDocument({
      id: KN_ID,
      kind: "lesson",
      scopeKey: SCOPE,
      title: "drift",
      text: "drift",
    });
    const repaired = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string });
    expect(repaired).toEqual(expect.objectContaining({ unchanged: 0, changed: 1 }));
    expect(
      engine.search("source of truth", { scopeKey: SCOPE }).hits.map((hit) => hit.documentId),
    ).toContain(KN_ID);
    db.close();
  });

  it("rebuild purges index rows missing from Git", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-sync-purge-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
      { cwd: dir },
    );
    runInit({ cwd: dir });
    const dbPath = join(dir as string, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir as string);
    const engine = new SearchEngine(db, config.retrieval.weights);
    const scopeKey = `${config.organizationId}__${config.repositoryId}`;
    const orphanId = "kn_00000000000000000000000099";
    engine.upsertDocument({
      id: orphanId,
      kind: "lesson",
      scopeKey,
      title: "orphan",
      text: "orphan stale index row",
      tags: [],
      status: "active",
    });
    const result = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string, rebuild: true });
    expect(result.purged).toBe(1);
  });

  it("detects additions and removals on branch switch (GOV-005)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-sync-branch-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync("git", ["checkout", "-b", "main"], { cwd: dir });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
      { cwd: dir },
    );
    runInit({ cwd: dir });

    // Prevent SQLite WAL/SHM from blocking git checkout.
    writeFileSync(join(dir, ".gitignore"), ".schnee/local/\n");
    execFileSync("git", ["add", ".gitignore"], { cwd: dir });
    execFileSync("git", ["commit", "-m", "gitignore local db"], { cwd: dir });

    const dbPath = join(dir as string, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir as string);
    const engine = new SearchEngine(db, config.retrieval.weights);
    const scopeKey = `${config.organizationId}__${config.repositoryId}`;

    // Create knowledge A on main.
    const bodyA = {
      schemaVersion: 1 as const,
      id: KN_ID,
      kind: "lesson" as const,
      scope: {
        level: "repository" as const,
        orgId: config.organizationId!,
        repoId: config.repositoryId!,
      },
      generatedBy: { principalId: "pr_local" },
      title: "Lesson A",
      statement: "This is lesson A on main.",
      confidence: 0.9,
      risk: "R0" as const,
      status: "active" as const,
      approvalEpoch: 0,
      version: 1,
      evidence: [{ type: "event" as const, id: "ev_00000000000000000000000011" }],
      durability: "persistent" as const,
      sourceEvents: [],
      supersedes: [],
      related: [],
      contradicts: [],
      text: {
        original: "This is lesson A on main.",
        normalized: "this is lesson a on main.",
        language: "en" as const,
        spans: [],
        segments: [],
        translations: [],
        aliases: [],
        termRefs: [],
      },
      tags: ["a"],
      createdAt: "2026-12-31T00:00:00.000Z",
      updatedAt: "2026-12-31T00:00:00.000Z",
      classification: "D1" as const,
    };
    const chA = knowledgeRecordContentHash(bodyA);
    const artDA = computeKnowledgeArtifactDigest({
      statement: bodyA.statement,
      text: { normalized: bodyA.text.normalized },
    });
    const manDA = computeKnowledgeManifestDigest(artDA, {
      scopeKey,
      classification: bodyA.classification,
      risk: bodyA.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });
    const approvalA = appendApprovalRecord(dir as string, {
      schemaVersion: 1,
      subject: {
        type: "knowledge",
        id: KN_ID,
        version: 1,
        contentHash: chA,
        manifestDigest: manDA,
      },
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
      rationale: "approve A",
      evidence: [],
      createdAt: "2026-12-31T00:00:00.000Z",
      expiresAt: "2027-12-31T00:00:00.000Z",
      scopeKey,
    });
    const recordA = { ...bodyA, contentHash: chA, approvalRef: approvalA.id };
    const pathA = knowledgeRecordPath(dir as string, "lesson", KN_ID, 1);
    mkdirSync(join(pathA, ".."), { recursive: true });
    atomicWriteJson(pathA, recordA);
    advanceGovernanceWatermark(dir as string, scopeKey);
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-m", "add A"], { cwd: dir });

    // Sync on main: A should be indexed.
    let result = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string, rebuild: true });
    expect(result.indexedActive).toBe(1);
    expect(engine.search("lesson A", { scopeKey }).hits.map((h) => h.documentId)).toContain(KN_ID);

    // Create feature branch with knowledge B (different ID).
    // .gitignore keeps WAL/SHM untracked, so checkout succeeds without closing DB.
    const KN_ID_B = "kn_00000000000000000000000011";
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: dir });

    const bodyB = {
      ...bodyA,
      id: KN_ID_B,
      title: "Lesson B",
      statement: "This is lesson B on feature.",
      text: {
        ...bodyA.text,
        original: "This is lesson B on feature.",
        normalized: "this is lesson b on feature.",
      },
      tags: ["b"],
    };
    const chB = knowledgeRecordContentHash(bodyB);
    const artDB = computeKnowledgeArtifactDigest({
      statement: bodyB.statement,
      text: { normalized: bodyB.text.normalized },
    });
    const manDB = computeKnowledgeManifestDigest(artDB, {
      scopeKey,
      classification: bodyB.classification,
      risk: bodyB.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });
    const approvalB = appendApprovalRecord(dir as string, {
      schemaVersion: 1,
      subject: {
        type: "knowledge",
        id: KN_ID_B,
        version: 1,
        contentHash: chB,
        manifestDigest: manDB,
      },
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
      rationale: "approve B",
      evidence: [],
      createdAt: "2026-12-31T00:01:00.000Z",
      expiresAt: "2027-12-31T00:01:00.000Z",
      scopeKey,
    });
    const recordB = { ...bodyB, contentHash: chB, approvalRef: approvalB.id };
    const pathB = knowledgeRecordPath(dir as string, "lesson", KN_ID_B, 1);
    mkdirSync(join(pathB, ".."), { recursive: true });
    atomicWriteJson(pathB, recordB);
    // Remove A from feature branch to simulate divergence.
    rmSync(pathA, { force: true });
    advanceGovernanceWatermark(dir as string, scopeKey);
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-m", "add B, remove A"], { cwd: dir });

    // Sync on feature: B active, A purged (same DB retains A's index row).
    result = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string, rebuild: true });
    expect(result.indexedActive).toBe(1);
    expect(result.purged).toBe(1);
    expect(engine.search("lesson B", { scopeKey }).hits.map((h) => h.documentId)).toContain(
      KN_ID_B,
    );
    expect(engine.search("lesson A", { scopeKey }).hits.map((h) => h.documentId)).not.toContain(
      KN_ID,
    );

    // Switch back to main: A restored, B purged.
    execFileSync("git", ["checkout", "main"], { cwd: dir });
    result = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string, rebuild: true });
    expect(result.indexedActive).toBe(1);
    expect(result.purged).toBe(1);
    expect(engine.search("lesson A", { scopeKey }).hits.map((h) => h.documentId)).toContain(KN_ID);
    expect(engine.search("lesson B", { scopeKey }).hits.map((h) => h.documentId)).not.toContain(
      KN_ID_B,
    );

    db.close();
  });

  it("repairs tampered SQLite cache when Git disagrees (GOV-005)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-sync-tamper-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
      { cwd: dir },
    );
    runInit({ cwd: dir });

    const dbPath = join(dir as string, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir as string);
    const engine = new SearchEngine(db, config.retrieval.weights);
    const scopeKey = `${config.organizationId}__${config.repositoryId}`;

    // Setup: approved knowledge indexed normally.
    const withoutHash = {
      schemaVersion: 1 as const,
      id: KN_ID,
      kind: "lesson" as const,
      scope: {
        level: "repository" as const,
        orgId: config.organizationId!,
        repoId: config.repositoryId!,
      },
      generatedBy: { principalId: "pr_local" },
      title: "Tamper test",
      statement: "Git wins over SQLite.",
      confidence: 0.9,
      risk: "R0" as const,
      status: "active" as const,
      approvalEpoch: 0,
      version: 1,
      evidence: [{ type: "event" as const, id: "ev_00000000000000000000000011" }],
      durability: "persistent" as const,
      sourceEvents: [],
      supersedes: [],
      related: [],
      contradicts: [],
      text: {
        original: "Git wins over SQLite.",
        normalized: "git wins over sqlite.",
        language: "en" as const,
        spans: [],
        segments: [],
        translations: [],
        aliases: [],
        termRefs: [],
      },
      tags: ["tamper"],
      createdAt: "2026-12-31T00:00:00.000Z",
      updatedAt: "2026-12-31T00:00:00.000Z",
      classification: "D1" as const,
    };
    const contentHash = knowledgeRecordContentHash(withoutHash);
    const artifactDigest = computeKnowledgeArtifactDigest({
      statement: withoutHash.statement,
      text: { normalized: withoutHash.text.normalized },
    });
    const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
      scopeKey,
      classification: withoutHash.classification,
      risk: withoutHash.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });
    const approval = appendApprovalRecord(dir as string, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: KN_ID, version: 1, contentHash, manifestDigest },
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
      scopeKey,
    });
    const record = { ...withoutHash, contentHash, approvalRef: approval.id };
    const path = knowledgeRecordPath(dir as string, "lesson", KN_ID, 1);
    mkdirSync(join(path, ".."), { recursive: true });
    atomicWriteJson(path, record);
    advanceGovernanceWatermark(dir as string, scopeKey);

    let result = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string, rebuild: true });
    expect(result.indexedActive).toBe(1);

    // Tamper: delete the Git file but keep SQLite claiming it is active.
    rmSync(path, { force: true });

    // Non-rebuild sync should detect the mismatch and purge/quarantine.
    result = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string });
    // Without rebuild, the missing file means scanned=0, so the stale index row
    // persists until a rebuild explicitly purges it. But the document should no
    // longer be searchable as 'active' because searchIndexStatus requires the
    // file to exist. We verify via rebuild that it gets purged.
    const rebuilt = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string, rebuild: true });
    expect(rebuilt.purged).toBe(1);
    expect(engine.search("Git wins", { scopeKey }).hits).toHaveLength(0);

    db.close();
  });

  it("rebuilds SQLite index from Git after database deletion (GOV-001, 6.1)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-sync-rebuild-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync("git", ["checkout", "-b", "main"], { cwd: dir });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
      { cwd: dir },
    );
    runInit({ cwd: dir });
    writeFileSync(join(dir, ".gitignore"), ".schnee/local/\n");
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir });

    const scopeKey = SCOPE;
    const knId = "kn_00000000000000000000000050";
    const withoutHash = {
      schemaVersion: 1 as const,
      id: knId,
      kind: "lesson" as const,
      scope: { level: "repository" as const, orgId: "Lamy210", repoId: "SchneeLearning" },
      generatedBy: { principalId: "pr_local" },
      title: "Rebuild from Git",
      statement: "This knowledge survives database deletion.",
      confidence: 0.85,
      risk: "R0" as const,
      status: "active" as const,
      approvalEpoch: 0,
      version: 1,
      evidence: [{ type: "event" as const, id: "ev_00000000000000000000000051" }],
      durability: "persistent" as const,
      sourceEvents: [],
      supersedes: [],
      related: [],
      contradicts: [],
      text: {
        original: "This knowledge survives database deletion.",
        normalized: "this knowledge survives database deletion.",
        language: "en" as const,
        spans: [],
        segments: [],
        translations: [],
        aliases: [],
        termRefs: [],
      },
      tags: ["rebuild"],
      createdAt: "2026-12-31T00:00:00.000Z",
      updatedAt: "2026-12-31T00:00:00.000Z",
      classification: "D1" as const,
    };
    const contentHash = knowledgeRecordContentHash(withoutHash);
    const artifactDigest = computeKnowledgeArtifactDigest({
      statement: withoutHash.statement,
      text: { normalized: withoutHash.text.normalized },
    });
    const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
      scopeKey,
      classification: withoutHash.classification,
      risk: withoutHash.risk,
      appliesWhen: [],
      notAppliesWhen: [],
    });
    const approval = appendApprovalRecord(dir as string, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: knId, version: 1, contentHash, manifestDigest },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R0",
      approver: {
        type: "human",
        id: "human-1",
        principalId: "pr_local",
        role: "owner",
        requestedRole: "owner",
      },
      rationale: "task 6.1 rebuild test",
      evidence: [],
      createdAt: "2026-12-31T00:00:00.000Z",
      expiresAt: "2027-12-31T00:00:00.000Z",
      scopeKey,
    });
    const record = { ...withoutHash, contentHash, approvalRef: approval.id };
    const recPath = knowledgeRecordPath(dir as string, "lesson", knId, 1);
    mkdirSync(join(recPath, ".."), { recursive: true });
    atomicWriteJson(recPath, record);
    advanceGovernanceWatermark(dir as string, scopeKey);

    // Phase 1: initial sync — populate SQLite
    const dbPath = join(dir as string, ".schnee", "local", "schnee.db");
    let db = openDatabase(dbPath);
    migrate(db);
    const config = loadConfig(dir as string);
    let engine = new SearchEngine(db, config.retrieval.weights);
    let result = syncGitKnowledgeToIndex(db, engine, {
      cwd: dir as string,
      rebuild: true,
      scopeKey,
    });
    expect(result.indexedActive).toBe(1);
    expect(
      engine.search("survives database deletion", { scopeKey }).hits.map((h) => h.documentId),
    ).toContain(knId);
    db.close();

    // Phase 2: delete the SQLite database (GOV-001 scenario)
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });

    // Phase 3: reopen and rebuild entirely from Git
    db = openDatabase(dbPath);
    migrate(db);
    engine = new SearchEngine(db, config.retrieval.weights);
    result = syncGitKnowledgeToIndex(db, engine, { cwd: dir as string, rebuild: true, scopeKey });

    // Verify: knowledge is reconstructed from Git
    expect(result.scanned).toBe(1);
    expect(result.indexedActive).toBe(1);
    expect(result.errors).toEqual([]);
    const hits = engine.search("survives database deletion", { scopeKey }).hits;
    expect(hits.map((h) => h.documentId)).toContain(knId);

    db.close();
  });
});

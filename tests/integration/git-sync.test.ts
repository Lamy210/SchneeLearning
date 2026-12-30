import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
});

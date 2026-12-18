import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../../src/cli/commands/init.js";
import { appendRevocationRecord } from "../../src/governance/chain.js";
import { assessLessonCandidateRisk } from "../../src/learning/ingest.js";
import { listKnowledgeRecordPaths, readKnowledgeRecord } from "../../src/memory/git/knowledge.js";
import {
  knowledgeIdFromCandidate,
  writeProposedLessonFromCandidate,
} from "../../src/memory/git/persist.js";
import { syncGitKnowledgeToIndex } from "../../src/memory/git/sync.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { loadConfig } from "../../src/shared/config.js";
import { repositoryScopeKey } from "../../src/shared/scope.js";
import { activateKnowledgeWithHumanApproval } from "../helpers/approve-knowledge-fixture.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function setupRepo(): { scopeKey: string; cwd: string } {
  dir = mkdtempSync(join(tmpdir(), "schnee-ingest-gov-"));
  execFileSync("git", ["init"], { cwd: dir });
  execFileSync(
    "git",
    ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
    { cwd: dir },
  );
  runInit({ cwd: dir });
  const config = loadConfig(dir);
  const scopeKey = repositoryScopeKey(config);
  if (!scopeKey) throw new Error("missing scope");
  return { scopeKey, cwd: dir };
}

describe("ingest proposed governance", () => {
  it("is idempotent and does not revive after revocation", () => {
    const { scopeKey, cwd } = setupRepo();
    const config = loadConfig(cwd);
    const candidateId = "lc_lesson_ev_test_01";
    const assessment = assessLessonCandidateRisk({ text: "safe lesson text", trusts: ["T1"] });
    const knowledgeId = knowledgeIdFromCandidate(candidateId);

    const fixedNow = "2026-12-18T12:00:00.000Z";
    const baseInput = {
      cwd,
      config,
      scopeKey,
      candidateId,
      text: "safe lesson text",
      assessment,
      sourceEventIds: ["ev_00000000000000000000000001"] as const,
      eventClassifications: ["D1"] as const,
      tags: ["explicit-correction"] as const,
      now: fixedNow,
    };
    const first = writeProposedLessonFromCandidate(baseInput);
    expect(first.outcome).toBe("created");

    const second = writeProposedLessonFromCandidate(baseInput);
    expect(second.outcome).toBe("unchanged");

    const proposed = readKnowledgeRecord(listKnowledgeRecordPaths(cwd)[0] as string);
    const active = activateKnowledgeWithHumanApproval({ cwd, scopeKey, record: proposed });

    appendRevocationRecord(cwd, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: knowledgeId, version: 1 },
      reasonCode: "incorrect",
      reason: "integration revoke",
      createdAt: "2026-12-18T12:01:00.000Z",
      scopeKey,
      revokedBy: { type: "human", id: "revoker", principalId: "pr_human" },
    });

    const third = writeProposedLessonFromCandidate({
      cwd,
      config,
      scopeKey,
      candidateId,
      text: "safe lesson text",
      assessment,
      sourceEventIds: ["ev_00000000000000000000000001"],
      eventClassifications: ["D1"],
      tags: ["explicit-correction"],
    });
    expect(third.outcome).toBe("skipped");
    expect(third.reason).toMatch(/revoked/i);

    const dbPath = join(cwd, ".schnee", "local", "schnee.db");
    const db = openDatabase(dbPath);
    migrate(db);
    const engine = new SearchEngine(db, config.retrieval.weights);
    try {
      syncGitKnowledgeToIndex(db, engine, { cwd, rebuild: true, scopeKey });
      const search = engine.search("safe lesson", { scopeKey });
      expect(search.noAnswer).toBe(true);
    } finally {
      db.close();
    }

    expect(active.status).toBe("active");
  });
});

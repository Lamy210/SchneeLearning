import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../../src/cli/commands/init.js";
import {
  createCodexAdapter,
  createCodexSkillAdapter,
  handleCodexHook,
} from "../../src/connect/codex/adapter.js";
import { withBusyRetry } from "../../src/connect/shared/hook.js";
import { listKnowledgeRecordPaths, readKnowledgeRecord } from "../../src/memory/git/knowledge.js";
import { readProposedLessonForTest } from "../../src/memory/git/persist.js";
import { syncGitKnowledgeToIndex } from "../../src/memory/git/sync.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { type AppendEventInput, appendEventWithJob } from "../../src/memory/local/events.js";
import { type EnqueueJobInput, enqueueJob } from "../../src/memory/local/jobs.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { loadConfig } from "../../src/shared/config.js";
import { repositoryScopeKey } from "../../src/shared/scope.js";
import type { ApprovalBinding, SkillVersionRecord } from "../../src/skill/record.js";
import { SKILL_ENTRY_FILE, SkillRegistry, verifySkillExport } from "../../src/skill/registry.js";
import { runWorkerOnce } from "../../src/worker/runner.js";
import { activateKnowledgeWithHumanApproval } from "../helpers/approve-knowledge-fixture.js";

const NOW = "2026-12-18T06:00:00.000Z";

interface CodexFixture {
  client: string;
  version: string;
  sessionId: string;
  hooks: Record<string, unknown>[];
  unknownHooks: Record<string, unknown>[];
  expectedEvents: string[];
  expectedCheckpointJobs: number;
}

const FIXTURE = JSON.parse(
  readFileSync(new URL("../fixtures/codex/hooks.json", import.meta.url), "utf8"),
) as CodexFixture;

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function setupRepo(prefix: string): string {
  const cwd = mkdtempSync(join(tmpdir(), prefix));
  execFileSync("git", ["init"], { cwd });
  execFileSync(
    "git",
    ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
    { cwd },
  );
  runInit({ cwd });
  return cwd;
}

function drainWorker(cwd: string, max = 20): number {
  let processed = 0;
  for (let index = 0; index < max; index += 1) {
    const result = runWorkerOnce({ cwd });
    if (!result.processed) break;
    processed += 1;
  }
  return processed;
}

function record(overrides: Partial<SkillVersionRecord> = {}): SkillVersionRecord {
  return {
    id: "sk_1",
    lineageId: "lin_1",
    name: "fixture-skill",
    version: 1,
    status: "active",
    statusVersion: 5,
    approvalEpoch: 2,
    contentHash: "c".repeat(64),
    manifestDigest: "m".repeat(64),
    classification: "D1",
    risk: "R1",
    capabilities: [],
    scopeKey: "org-a__repo-a",
    appliesWhen: ["fixture replay"],
    notAppliesWhen: [],
    requires: [],
    conflictsWith: [],
    generatedByPrincipalId: "agent-1",
    history: [],
    ...overrides,
  };
}

function approval(overrides: Partial<ApprovalBinding> = {}): ApprovalBinding {
  return {
    approvalId: "ap_1",
    subjectId: "sk_1",
    subjectVersion: 1,
    contentHash: "c".repeat(64),
    manifestDigest: "m".repeat(64),
    approvalEpoch: 2,
    risk: "R1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    approverPrincipalId: "user-1",
    approverRole: "approver",
    ...overrides,
  };
}

describe("Codex fixture E2E (CLNT-CX-037)", () => {
  it("replays fixture hooks → events → candidate → approval → search", () => {
    dir = setupRepo("schnee-codex-fixture-");
    const cwd = dir;
    const config = loadConfig(cwd);
    const scope = repositoryScopeKey(config) as string;
    const databasePath = join(cwd, ".schnee", "local", "schnee.db");
    const db = openDatabase(databasePath);
    migrate(db);

    const warnings: string[] = [];
    const client = createCodexAdapter({
      scopeKey: scope,
      sessionId: FIXTURE.sessionId,
      version: FIXTURE.version,
      now: () => NOW,
    });
    const runtime = {
      appendEventWithJob(event: AppendEventInput, job: EnqueueJobInput) {
        const retried = withBusyRetry(() => appendEventWithJob(db, event, job), 3);
        if (!retried.ok) throw new Error(retried.error);
        return retried.value;
      },
      enqueueJob(job: EnqueueJobInput) {
        return enqueueJob(db, job);
      },
      warn(message: string) {
        warnings.push(message);
      },
    };

    for (const hook of FIXTURE.hooks) {
      const outcome = handleCodexHook(client, hook, runtime);
      expect(outcome.handled, String(hook.hook_event_name)).toBe(true);
      expect(outcome.error).toBeUndefined();
    }
    for (const hook of FIXTURE.unknownHooks) {
      // Ignored and recorded, never thrown (CLNT-CX-032).
      expect(handleCodexHook(client, hook, runtime).handled).toBe(false);
    }
    expect(warnings).toEqual([expect.stringContaining("SomethingNew")]);

    const stored = (db.prepare("SELECT type FROM events").all() as { type: string }[]).map(
      (row) => row.type,
    );
    expect(stored.sort()).toEqual([...FIXTURE.expectedEvents].sort());
    db.close();

    // One learning job per event plus the compaction checkpoint.
    expect(drainWorker(cwd)).toBe(FIXTURE.expectedEvents.length + FIXTURE.expectedCheckpointJobs);

    const searchDb = openDatabase(databasePath);
    const engine = new SearchEngine(searchDb, config.retrieval.weights);
    try {
      const paths = listKnowledgeRecordPaths(cwd);
      expect(paths.length).toBe(1);
      const proposed = readKnowledgeRecord(paths[0] as string);
      expect(proposed.status).toBe("proposed");
      readProposedLessonForTest(cwd, proposed.id);

      activateKnowledgeWithHumanApproval({
        cwd,
        scopeKey: scope,
        record: proposed,
        approverPrincipal: "pr_human_reviewer",
      });
      const syncResult = syncGitKnowledgeToIndex(searchDb, engine, {
        cwd,
        rebuild: true,
        scopeKey: scope,
      });
      expect(syncResult.indexedActive).toBe(1);

      const response = engine.search(proposed.text.original, { scopeKey: scope });
      expect(response.noAnswer).toBe(false);
      expect(response.hits.map((hit) => hit.documentId)).toContain(proposed.id);
    } finally {
      searchDb.close();
    }
  });

  it("exports fixture skills to the Codex load path without overwriting foreign files", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-codex-skills-e2e-"));
    const target = join(dir, ".agents", "skills");
    const registry = new SkillRegistry();
    registry.register(record(), approval());
    registry.register(
      record({ id: "sk_pending", lineageId: "lin_2", status: "pending_approval" }),
      approval({ subjectId: "sk_pending" }),
    );
    const skills = createCodexSkillAdapter({
      registry,
      scopeKey: "org-a__repo-a",
      isAuthorized: () => true,
      now: NOW,
    });
    const adapter = createCodexAdapter({
      scopeKey: "org-a__repo-a",
      version: FIXTURE.version,
      now: () => NOW,
      skills,
    });

    // Only Active, approved skills are listed (CLNT-CX-033).
    const listed = await adapter.skills.listAvailable("org-a__repo-a");
    expect(listed.map((skill) => skill.id)).toEqual(["sk_1"]);

    const first = await adapter.skills.exportSkills(listed, { directory: target });
    expect(first.written).toEqual(["sk_1"]);
    expect(verifySkillExport(target)).toEqual(expect.objectContaining({ ok: true }));

    // A hand-written skill in the load path is never touched.
    const foreign = join(target, "manual-skill", SKILL_ENTRY_FILE);
    mkdirSync(join(target, "manual-skill"), { recursive: true });
    writeFileSync(foreign, "manual skill");
    const second = await adapter.skills.exportSkills(listed, { directory: target });
    expect(second.written).toEqual(["sk_1"]);
    expect(readFileSync(foreign, "utf8")).toBe("manual skill");
    // Verification reports it instead of silently trusting the directory.
    expect(verifySkillExport(target).violations).toEqual([expect.stringContaining("manual-skill")]);
  });
});

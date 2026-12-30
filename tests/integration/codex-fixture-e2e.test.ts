import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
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
import { compileInputFromKnowledge, compileSkill } from "../../src/skill/evolution.js";
import type { ApprovalBinding, SkillVersionRecord } from "../../src/skill/record.js";
import {
  SKILL_ENTRY_FILE,
  SKILL_MANIFEST_FILE,
  SkillRegistry,
  verifySkillExport,
} from "../../src/skill/registry.js";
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
  it("replays fixture hooks → events → candidate → approval → search → skill export", async () => {
    dir = setupRepo("schnee-codex-fixture-");
    const cwd = dir;
    const config = loadConfig(cwd);
    const scope = repositoryScopeKey(config) as string;
    const databasePath = join(cwd, ".schnee", "local", "schnee.db");

    // 1. Fixture replay through the real hook handler into the local event store.
    const warnings: string[] = [];
    const db = openDatabase(databasePath);
    try {
      migrate(db);
      const client = createCodexAdapter({
        scopeKey: scope,
        sessionId: FIXTURE.sessionId,
        version: FIXTURE.version,
        now: () => NOW,
      });
      const runtime = {
        appendEventWithJob(
          event: AppendEventInput,
          job: EnqueueJobInput,
          options?: { maxPayloadBytes?: number },
        ) {
          const retried = withBusyRetry(() => appendEventWithJob(db, event, job, options), 3);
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

      // Compaction is a job, not an event, and carries its phase.
      const checkpoints = db
        .prepare("SELECT payload FROM jobs WHERE type = 'session.checkpoint'")
        .all() as { payload: string }[];
      expect(checkpoints).toHaveLength(FIXTURE.expectedCheckpointJobs);
      expect(JSON.parse(checkpoints[0]?.payload ?? "{}")).toEqual({
        phase: "pre",
        sessionId: FIXTURE.sessionId,
      });
    } finally {
      db.close();
    }

    // 2. Worker: one learning job per event plus the checkpoint.
    expect(drainWorker(cwd)).toBe(FIXTURE.expectedEvents.length + FIXTURE.expectedCheckpointJobs);

    // 3. Candidate → approval → search.
    let searchDb: DatabaseSync | undefined;
    try {
      searchDb = openDatabase(databasePath);
      const engine = new SearchEngine(searchDb, config.retrieval.weights);
      const paths = listKnowledgeRecordPaths(cwd);
      expect(paths).toHaveLength(1);
      const proposed = readKnowledgeRecord(paths[0] as string);
      expect(proposed.status).toBe("proposed");
      // The candidate derives from the fixture prompt, not from some other event.
      expect(proposed.text.original).toContain("フィクスチャ");
      readProposedLessonForTest(cwd, proposed.id);

      // Proposed knowledge is never searchable, even after indexing.
      const beforeSync = syncGitKnowledgeToIndex(searchDb, engine, {
        cwd,
        rebuild: true,
        scopeKey: scope,
      });
      expect(beforeSync.indexedActive).toBe(0);
      expect(engine.search("フィクスチャ", { scopeKey: scope }).noAnswer).toBe(true);

      const approved = activateKnowledgeWithHumanApproval({
        cwd,
        scopeKey: scope,
        record: proposed,
        approverPrincipal: "pr_human_reviewer",
      });
      const afterSync = syncGitKnowledgeToIndex(searchDb, engine, {
        cwd,
        rebuild: true,
        scopeKey: scope,
      });
      expect(afterSync.indexedActive).toBe(1);
      const response = engine.search(approved.text.original, { scopeKey: scope });
      expect(response.noAnswer).toBe(false);
      expect(response.hits.map((hit) => hit.documentId)).toContain(approved.id);

      // 4. Skill export from the approved knowledge, not from a hand-built body.
      const compiled = await compileSkill([compileInputFromKnowledge(approved)], {
        name: "fixture-skill",
        lineageId: "lin_fixture",
        scopeKey: scope,
      });
      const registry = new SkillRegistry();
      registry.register(
        record({
          id: "sk_compiled",
          lineageId: compiled.lineageId,
          name: compiled.name,
          contentHash: compiled.contentHash,
          manifestDigest: compiled.manifestDigest,
          scopeKey: scope,
          appliesWhen: [...compiled.appliesWhen],
        }),
        approval({
          approvalId: "ap_compiled",
          subjectId: "sk_compiled",
          contentHash: compiled.contentHash,
          manifestDigest: compiled.manifestDigest,
        }),
      );
      registry.register(
        record({ id: "sk_expired", lineageId: "lin_expired" }),
        approval({ subjectId: "sk_expired", expiresAt: "2020-01-01T00:00:00.000Z" }),
      );
      registry.register(
        record({ id: "sk_unauthorized", lineageId: "lin_unauthorized" }),
        approval({ subjectId: "sk_unauthorized" }),
      );

      const target = join(cwd, ".agents", "skills");
      const skills = createCodexSkillAdapter({
        registry,
        scopeKey: scope,
        isAuthorized: (item) => item.id !== "sk_unauthorized",
        allowedDirs: [target],
        now: NOW,
      });
      const adapter = createCodexAdapter({
        scopeKey: scope,
        version: FIXTURE.version,
        now: () => NOW,
        skills,
      });
      const listed = await adapter.skills.listAvailable(scope);
      expect(listed.map((skill) => skill.id)).toEqual(["sk_compiled"]);

      const exported = await adapter.skills.exportSkills(listed, { directory: target });
      expect(exported.written).toEqual(["sk_compiled"]);
      // The exported manifest entry is bound to the skill compiled from the
      // approved knowledge, so the whole chain is traceable.
      const manifest = JSON.parse(readFileSync(join(target, SKILL_MANIFEST_FILE), "utf8")) as {
        entries: Record<string, unknown>[];
      };
      expect(manifest.entries).toEqual([
        expect.objectContaining({
          id: "sk_compiled",
          contentHash: compiled.contentHash,
          manifestDigest: compiled.manifestDigest,
        }),
      ]);
      expect(compiled.provenance.knowledgeIds).toEqual([approved.id]);
      expect(compiled.body).toContain(approved.id);
      expect(verifySkillExport(target)).toEqual(expect.objectContaining({ ok: true }));

      // A hand-written skill in the load path is never touched.
      const foreign = join(target, "manual-skill", SKILL_ENTRY_FILE);
      mkdirSync(join(target, "manual-skill"), { recursive: true });
      writeFileSync(foreign, "manual skill");
      await adapter.skills.exportSkills(listed, { directory: target });
      expect(readFileSync(foreign, "utf8")).toBe("manual skill");
      expect(verifySkillExport(target).violations).toEqual([
        expect.stringContaining("manual-skill"),
      ]);
    } finally {
      searchDb?.close();
    }
  });
});

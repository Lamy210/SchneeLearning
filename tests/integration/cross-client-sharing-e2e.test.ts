import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../../src/cli/commands/init.js";
import {
  createClaudeCodeAdapter,
  handleClaudeCodeHook,
} from "../../src/connect/claude-code/adapter.js";
import { withBusyRetry } from "../../src/connect/shared/hook.js";
import { listKnowledgeRecordPaths, readKnowledgeRecord } from "../../src/memory/git/knowledge.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { type AppendEventInput, appendEventWithJob } from "../../src/memory/local/events.js";
import { type EnqueueJobInput, enqueueJob } from "../../src/memory/local/jobs.js";
import { loadConfig } from "../../src/shared/config.js";
import { repositoryScopeKey } from "../../src/shared/scope.js";
import { SharedKnowledgeCache } from "../../src/sharing/cache.js";
import { syncSharedKnowledgeFromGit } from "../../src/sharing/git-sync.js";
import { runWorkerOnce } from "../../src/worker/runner.js";
import { activateKnowledgeWithHumanApproval } from "../helpers/approve-knowledge-fixture.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("cross-client sharing E2E (P1-18 §5.1)", () => {
  it("Claude Code hook → worker → approval → shared cache sync with attribution and scope enforcement", () => {
    // 1. Setup: temp git repo + schnee init
    dir = mkdtempSync(join(tmpdir(), "schnee-cross-client-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/example-org/example-repo.git"],
      { cwd: dir },
    );
    runInit({ cwd: dir });

    const config = loadConfig(dir);
    const scopeKey = repositoryScopeKey(config);
    expect(scopeKey).toBeDefined();
    const scope = scopeKey as string;

    const databasePath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(databasePath);
    migrate(db);

    // 2. Claude Code hook: UserPromptSubmit with explicit correction signal
    const client = createClaudeCodeAdapter({
      scopeKey: scope,
      sessionId: "sess-cc-e2e",
      now: () => "2026-12-21T10:00:00.000Z",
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
    };

    const outcome = handleClaudeCodeHook(
      client,
      {
        hook_event_name: "UserPromptSubmit",
        session_id: "sess-cc-e2e",
        prompt: "今後はキャッシュキーを変更するたびに削除手順を必ず文書化してください",
      },
      runtime,
    );
    expect(outcome.handled).toBe(true);
    expect(outcome.error).toBeUndefined();

    db.close();

    // 3. Worker processes the ingest job → writes proposed lesson to Git
    const worker = runWorkerOnce({ cwd: dir });
    expect(worker.processed).toBe(true);
    expect(worker.jobType).toBe("learning.ingest");

    const paths = listKnowledgeRecordPaths(dir);
    expect(paths.length).toBe(1);
    const proposed = readKnowledgeRecord(paths[0] as string);
    expect(proposed.status).toBe("proposed");
    expect(proposed.generatedBy.clientId).toBe("claude-code");
    expect(proposed.generatedBy.sessionId).toBe("sess-cc-e2e");

    // 4. Human approval → status becomes active
    const approved = activateKnowledgeWithHumanApproval({
      cwd: dir,
      scopeKey: scope,
      record: proposed,
      approverPrincipal: "pr_human_reviewer_e2e",
      now: "2026-12-21T10:05:00.000Z",
    });
    expect(approved.status).toBe("active");

    // 5. Sync Git → OpenCode's SharedKnowledgeCache
    const opencodeDb = openDatabase(":memory:");
    migrate(opencodeDb);
    const opencodeCache = new SharedKnowledgeCache(opencodeDb, () => "2026-12-21T10:10:00.000Z");

    const syncResult = syncSharedKnowledgeFromGit(opencodeCache, dir, {
      client: "opencode",
      policy: { allowedScopeKeys: [scope] },
    });
    expect(syncResult.imported).toBe(1);
    expect(syncResult.errors).toEqual([]);

    // 6. Verify attribution survived the hop
    const attribution = opencodeCache.attribution(approved.id);
    expect(attribution).toBeDefined();
    expect(attribution?.client).toBe("claude-code");
    expect(attribution?.sessionId).toBe("sess-cc-e2e");
    expect(attribution?.agentId).toBe("pr_learning_ingest");
    expect(attribution?.approverId).toBe("pr_human_reviewer_e2e");

    // 7. Verify scope enforcement: visible only for allowed scopes
    expect(opencodeCache.visible([scope]).map((r) => r.id)).toContain(approved.id);
    expect(opencodeCache.visible(["org-other__repo-other"]).map((r) => r.id)).not.toContain(
      approved.id,
    );

    // 8. Verify searchable includes the approved record
    const searchable = opencodeCache.searchable([scope]);
    expect(searchable.map((r) => r.id)).toContain(approved.id);

    opencodeDb.close();
  });

  it("unapproved knowledge stays out of searchable even after sync", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-cross-client-unapproved-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/example-org/example-repo.git"],
      { cwd: dir },
    );
    runInit({ cwd: dir });

    const config = loadConfig(dir);
    const scope = repositoryScopeKey(config) as string;
    const databasePath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(databasePath);
    migrate(db);

    const client = createClaudeCodeAdapter({
      scopeKey: scope,
      sessionId: "sess-cc-unapproved",
      now: () => "2026-12-21T11:00:00.000Z",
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
    };

    handleClaudeCodeHook(
      client,
      {
        hook_event_name: "UserPromptSubmit",
        session_id: "sess-cc-unapproved",
        prompt: "今後はマイグレーションを追加するたびにロールバック手順を必ず文書化して",
      },
      runtime,
    );
    db.close();

    runWorkerOnce({ cwd: dir });

    const paths = listKnowledgeRecordPaths(dir);
    expect(paths.length).toBe(1);
    const proposed = readKnowledgeRecord(paths[0] as string);
    expect(proposed.status).toBe("proposed");

    // Sync WITHOUT approval
    const cacheDb = openDatabase(":memory:");
    migrate(cacheDb);
    const cache = new SharedKnowledgeCache(cacheDb, () => "2026-12-21T11:05:00.000Z");
    syncSharedKnowledgeFromGit(cache, dir, {
      client: "opencode",
      policy: { allowedScopeKeys: [scope] },
    });

    // Proposed records are in the cache but NOT searchable
    expect(cache.records().map((r) => r.id)).toContain(proposed.id);
    expect(cache.searchable([scope]).map((r) => r.id)).not.toContain(proposed.id);

    cacheDb.close();
  });
});

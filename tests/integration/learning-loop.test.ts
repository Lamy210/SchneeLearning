import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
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
import { readProposedLessonForTest } from "../../src/memory/git/persist.js";
import { syncGitKnowledgeToIndex } from "../../src/memory/git/sync.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { type AppendEventInput, appendEventWithJob } from "../../src/memory/local/events.js";
import type { EnqueueJobInput } from "../../src/memory/local/jobs.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { loadConfig } from "../../src/shared/config.js";
import { repositoryScopeKey } from "../../src/shared/scope.js";
import { runWorkerOnce } from "../../src/worker/runner.js";
import { activateKnowledgeWithHumanApproval } from "../helpers/approve-knowledge-fixture.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("learning loop", () => {
  it("init → hook → worker persists proposed; search works after human approval fixture", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-loop-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
      {
        cwd: dir,
      },
    );
    runInit({ cwd: dir });

    const config = loadConfig(dir);
    const scopeKey = repositoryScopeKey(config);
    expect(scopeKey).toBeDefined();
    expect(existsSync(join(dir, "schnee.config.json"))).toBe(true);

    const databasePath = join(dir, ".schnee", "local", "schnee.db");
    const db = openDatabase(databasePath);
    migrate(db);

    const scope = scopeKey as string;
    const client = createClaudeCodeAdapter({
      scopeKey: scope,
      sessionId: "sess-loop",
      now: () => "2026-12-18T04:00:00.000Z",
    });
    const runtime = {
      appendEventWithJob(event: AppendEventInput, job: EnqueueJobInput) {
        const retried = withBusyRetry(() => appendEventWithJob(db, event, job), 3);
        if (!retried.ok) throw new Error(retried.error);
        return retried.value;
      },
      enqueueJob(_job: EnqueueJobInput) {
        throw new Error("unexpected direct enqueue");
      },
    };

    const outcome = handleClaudeCodeHook(
      client,
      {
        hook_event_name: "UserPromptSubmit",
        session_id: "sess-loop",
        prompt: "今後はキャッシュキーを変更するたびに削除手順を文書化して",
      },
      runtime,
    );
    expect(outcome.handled).toBe(true);
    expect(outcome.error).toBeUndefined();

    db.close();

    const worker = runWorkerOnce({ cwd: dir });
    expect(worker.processed).toBe(true);
    expect(worker.jobType).toBe("learning.ingest");

    const searchDb = openDatabase(databasePath);
    const engine = new SearchEngine(searchDb, config.retrieval.weights);
    try {
      const beforeApproval = engine.search("キャッシュキー 削除", { scopeKey: scope });
      expect(beforeApproval.noAnswer).toBe(true);

      const paths = listKnowledgeRecordPaths(dir as string);
      expect(paths.length).toBe(1);
      const proposed = readKnowledgeRecord(paths[0] as string);
      expect(proposed.status).toBe("proposed");
      readProposedLessonForTest(dir as string, proposed.id);
      expect(proposed.approvalRef).toBeUndefined();
      expect(proposed.generatedBy.principalId).toBe("pr_learning_ingest");

      activateKnowledgeWithHumanApproval({
        cwd: dir as string,
        scopeKey: scope,
        record: proposed,
        approverPrincipal: "pr_human_reviewer",
      });
      const syncResult = syncGitKnowledgeToIndex(searchDb, engine, {
        cwd: dir as string,
        rebuild: true,
        scopeKey: scope,
      });
      expect(syncResult.indexedActive).toBe(1);

      const afterApproval = engine.search(proposed.text.original, { scopeKey: scope });
      expect(afterApproval.noAnswer).toBe(false);
      expect(afterApproval.hits.length).toBeGreaterThan(0);
    } finally {
      searchDb.close();
    }
  });
});

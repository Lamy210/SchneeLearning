#!/usr/bin/env node
import { resolve } from "node:path";
import { Command } from "commander";
import {
  applyClaudeCodeMcpRegistration,
  CLAUDE_MCP_CONFIG_FILE,
  previewClaudeCodeMcpRegistration,
} from "../connect/claude-code/mcp.js";
import { applyCodexMcpRegistration, previewCodexMcpRegistration } from "../connect/codex/mcp.js";
import {
  applyOpencodeMcpRegistration,
  OPENCODE_CONFIG_FILE,
  previewOpencodeMcpRegistration,
  SCHNEE_MCP_SERVER,
} from "../connect/opencode/mcp.js";
import {
  runAdaptiveActivate,
  runAdaptiveEvaluate,
  runAdaptiveHistory,
  runAdaptiveInit,
  runAdaptivePropose,
  runAdaptiveRollback,
  runAdaptiveStatus,
} from "./commands/adaptive.js";
import { runAnalyticsDashboard, runAnalyticsReport } from "./commands/analytics.js";
import { runBackup, runBackupVerify, runRestore } from "./commands/backup.js";
import { runDoctor } from "./commands/doctor.js";
import { runEval } from "./commands/eval.js";
import { runGovStatus, runGovWatermarkAdvance } from "./commands/gov.js";
import { runHooksInstall, runHooksPreflight } from "./commands/hooks.js";
import { runIndexRebuild } from "./commands/index-rebuild.js";
import { runInit } from "./commands/init.js";
import { runMcp } from "./commands/mcp.js";
import { runMemoryCommit } from "./commands/memory-commit.js";
import { runPrune } from "./commands/prune.js";
import { runSearch } from "./commands/search.js";
import { runSync } from "./commands/sync.js";
import { parseChecks, runVerifyAttest, runVerifyCheck } from "./commands/verify.js";
import { runWorker } from "./commands/worker.js";

const program = new Command();
program.name("schnee").description("SchneeLearning CLI").version("0.0.0");

const initCommand = program
  .command("init")
  .description("initialize .schnee, config, and local database")
  .option("--force", "overwrite the existing config", false)
  .option("--cwd <path>", "working directory", process.cwd());
initCommand.action(() => {
  const options = initCommand.opts<{ force: boolean; cwd: string }>();
  const cwd = resolve(options.cwd);
  const result = runInit({ cwd, force: options.force });
  console.log(`config: ${result.configPath}${result.createdConfig ? " (created)" : " (existing)"}`);
  console.log(`database: ${result.databasePath}`);
  console.log(
    result.applied.length > 0
      ? `migrations applied: ${result.applied.join(", ")}`
      : "migrations: up to date",
  );
});

const doctorCommand = program
  .command("doctor")
  .description("check the local environment")
  .option("--cwd <path>", "working directory", process.cwd())
  .option("--verify-git", "verify Git governance chain and watermark", false);
doctorCommand.action(() => {
  const options = doctorCommand.opts<{ cwd: string; verifyGit: boolean }>();
  const report = runDoctor({ cwd: resolve(options.cwd), verifyGit: options.verifyGit });
  for (const check of report.checks) {
    const mark = check.ok ? "ok" : check.blocking ? "FAIL" : "warn";
    console.log(`${mark.padEnd(4)} ${check.name.padEnd(9)} ${check.detail}`);
  }
  process.exitCode = report.ok ? 0 : 1;
});

const backupCommand = program
  .command("backup")
  .description("create a consistent backup of the local database")
  .option("--out <dir>", "backup directory")
  .option("--cwd <path>", "working directory", process.cwd());
backupCommand.action(() => {
  const options = backupCommand.opts<{ out?: string; cwd: string }>();
  const cwd = resolve(options.cwd);
  try {
    const result = runBackup({
      cwd,
      // Relative paths are relative to --cwd, like the database itself.
      ...(options.out ? { out: resolve(cwd, options.out) } : {}),
    });
    console.log(
      `backup: ${result.path} (${result.bytes} bytes, schema ${result.schemaVersion ?? "none"})`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const backupVerifyCommand = backupCommand
  .command("verify")
  .argument("<file>", "backup file")
  .description("verify a backup file without restoring it");
backupVerifyCommand.action(() => {
  const file = backupVerifyCommand.args[0] ?? "";
  try {
    const result = runBackupVerify(file);
    console.log(
      `${result.ok ? "ok" : "FAIL"} ${result.path} integrity=${result.integrity} schema=${result.schemaVersion ?? "none"}`,
    );
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const restoreCommand = program
  .command("restore")
  .argument("<file>", "verified backup file")
  .description("replace the local database with a verified backup")
  .option("--yes", "actually replace the database", false)
  .option("--cwd <path>", "working directory", process.cwd());
restoreCommand.action(() => {
  const options = restoreCommand.opts<{ yes: boolean; cwd: string }>();
  const cwd = resolve(options.cwd);
  const file = resolve(cwd, restoreCommand.args[0] ?? "");
  try {
    const result = runRestore({ cwd, file, yes: options.yes });
    if (!result.restored) {
      console.log(`backup verified; re-run with --yes to restore ${file}`);
      return;
    }
    console.log(`restored: ${file}`);
    if (result.safetyBackup) console.log(`previous database backed up to ${result.safetyBackup}`);
    if (result.governanceVerification) {
      const gv = result.governanceVerification;
      if (gv.ok) {
        console.log(`governance chain verified for ${gv.scopeKey}`);
      } else {
        console.warn(
          `warning: governance chain invalid for ${gv.scopeKey}: ${gv.errors.join("; ")}`,
        );
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const pruneCommand = program
  .command("prune")
  .description("apply retention to the local event store")
  .option("--before <date>", "delete events recorded before this ISO date")
  .option("--dry-run", "report what would be deleted", false)
  .option("--cwd <path>", "working directory", process.cwd());
pruneCommand.action(() => {
  const options = pruneCommand.opts<{ before?: string; dryRun: boolean; cwd: string }>();
  try {
    const result = runPrune({
      cwd: resolve(options.cwd),
      ...(options.before ? { before: options.before } : {}),
      dryRun: options.dryRun,
    });
    console.log(
      `${result.dryRun ? "would delete" : "deleted"} ${result.deletedEvents} events, cleared ${result.clearedPayloads} payloads, kept ${result.keptForJobs} events for active jobs`,
    );
    console.log(
      `cutoffs: events ${result.cutoffs.events}, raw sessions ${result.cutoffs.rawSessions}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const indexCommand = program.command("index").description("search index maintenance");

const indexRebuildCommand = indexCommand
  .command("rebuild")
  .description("rebuild the search index from Git records")
  .option("--all", "rebuild the whole index from this repository's Git", false)
  .option("--scope-key <key>", "scope to rebuild")
  .option("--cwd <path>", "working directory", process.cwd());
indexRebuildCommand.action(() => {
  const options = indexRebuildCommand.opts<{ all: boolean; scopeKey?: string; cwd: string }>();
  try {
    const result = runIndexRebuild({
      cwd: resolve(options.cwd),
      all: options.all === true,
      ...(options.scopeKey ? { scopeKey: options.scopeKey } : {}),
    });
    console.log(
      `index rebuild: cleared=${(result as unknown as Record<string, unknown>).cleared ?? 0} scanned=${result.scanned} active=${result.indexedActive} quarantined=${result.indexedQuarantined} revoked=${result.indexedRevoked} unchanged=${result.unchanged} changed=${result.changed} skipped=${result.skipped} purged=${result.purged} approved-unapplied=${result.approvedUnapplied.length}`,
    );
    if (result.errors.length > 0) {
      for (const error of result.errors) console.error(`${error.path}: ${error.message}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const verifyCommand = program
  .command("verify")
  .description("create or check a local verification attestation")
  .option("--attest", "create an attestation", false)
  .option("--check <file>", "check an attestation against the current tree")
  .option("--checks <list>", "comma-separated package scripts to run", "typecheck,lint,test")
  .option("--out <path>", "output path for the attestation")
  .option("--cwd <path>", "working directory", process.cwd());
verifyCommand.action(() => {
  const options = verifyCommand.opts<{
    attest: boolean;
    check?: string;
    checks: string;
    out?: string;
    cwd: string;
  }>();
  const cwd = resolve(options.cwd);
  if (options.check) {
    const result = runVerifyCheck(cwd, options.check);
    if (result.ok) {
      console.log("attestation matches the current tree");
    } else {
      console.error(`mismatch: ${result.mismatches.join(", ")}`);
      process.exitCode = 1;
    }
    return;
  }
  if (!options.attest) {
    console.error("specify --attest or --check <file>");
    process.exitCode = 2;
    return;
  }
  const result = runVerifyAttest({
    cwd,
    checks: parseChecks(options.checks),
    ...(options.out ? { out: options.out } : {}),
  });
  console.log(`attestation: ${result.path}`);
  console.log(`result: ${result.attestation.result}`);
  if (result.attestation.result !== "passed") process.exitCode = 1;
});

const hooksCommand = program
  .command("hooks")
  .description("git hook safety checks and lefthook install");

const hooksPreflightCommand = hooksCommand
  .command("preflight")
  .description("detect foreign git/husky hooks before lefthook install")
  .option("--cwd <path>", "working directory", process.cwd());
hooksPreflightCommand.action(() => {
  const options = hooksPreflightCommand.opts<{ cwd: string }>();
  const result = runHooksPreflight({ cwd: resolve(options.cwd) });
  if (result.lefthookManaged) {
    console.log("lefthook: already managing hooks");
  }
  if (result.conflicts.length === 0) {
    console.log("ok: no foreign hooks detected; safe to run `schnee hooks install`");
    return;
  }
  console.error("foreign hooks detected; install blocked without --yes:");
  for (const conflict of result.conflicts) {
    console.error(`  [${conflict.kind}] ${conflict.path} — ${conflict.detail}`);
  }
  process.exitCode = 1;
});

const hooksInstallCommand = hooksCommand
  .command("install")
  .description("run lefthook install after preflight (QG-103)")
  .option("--yes", "install even when foreign hooks are present", false)
  .option("--cwd <path>", "working directory", process.cwd());
hooksInstallCommand.action(() => {
  const options = hooksInstallCommand.opts<{ yes: boolean; cwd: string }>();
  const result = runHooksInstall({ cwd: resolve(options.cwd), yes: options.yes });
  if (!result.preflight.ok && options.yes !== true) {
    console.error(
      "install blocked: foreign hooks present. Run `schnee hooks preflight` for details.",
    );
    for (const conflict of result.preflight.conflicts) {
      console.error(`  [${conflict.kind}] ${conflict.path}`);
    }
    console.error("Re-run with --yes only after you have integrated or backed up existing hooks.");
    process.exitCode = 1;
    return;
  }
  if (result.installed) {
    console.log("lefthook install: ok");
  }
});

const syncCommand = program
  .command("sync")
  .description("reconcile Git knowledge records into the local search index")
  .option("--rebuild", "rebuild feature vectors after sync", false)
  .option("--cwd <path>", "working directory", process.cwd());
syncCommand.action(async () => {
  const options = syncCommand.opts<{ rebuild: boolean; cwd: string }>();
  try {
    await runSync({ cwd: resolve(options.cwd), rebuild: options.rebuild === true });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const searchCommand = program
  .command("search")
  .description("search the local index without a client connection (clientless fallback)")
  .argument("<query>", "search query")
  .option("--limit <n>", "maximum number of hits", "10")
  .option("--cwd <path>", "working directory", process.cwd());
searchCommand.action(() => {
  const options = searchCommand.opts<{ limit: string; cwd: string }>();
  try {
    const parsedLimit = Number(options.limit);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
      throw new Error("--limit must be a positive integer");
    }
    const result = runSearch({
      cwd: resolve(options.cwd),
      query: searchCommand.args[0] ?? "",
      limit: parsedLimit,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const workerCommand = program
  .command("worker")
  .description("process persistent learning and session jobs")
  .option("--once", "process a single job and exit", false)
  .option("--max-jobs <n>", "stop after N jobs (default: drain the queue)")
  .option("--watch", "keep polling when the queue is empty until stopped", false)
  .option("--cwd <path>", "working directory", process.cwd());
workerCommand.action(async () => {
  const options = workerCommand.opts<{
    once: boolean;
    maxJobs?: string;
    watch: boolean;
    cwd: string;
  }>();
  const maxJobs = options.maxJobs !== undefined ? Number(options.maxJobs) : undefined;
  const controller = new AbortController();
  let stoppedBy: NodeJS.Signals | undefined;
  const stop = (signal: NodeJS.Signals) => {
    stoppedBy = signal;
    controller.abort();
  };
  const onInt = () => stop("SIGINT");
  const onTerm = () => stop("SIGTERM");
  process.once("SIGINT", onInt);
  process.once("SIGTERM", onTerm);
  try {
    await runWorker({
      cwd: resolve(options.cwd),
      once: options.once === true,
      watch: options.watch === true,
      signal: controller.signal,
      ...(maxJobs !== undefined && Number.isFinite(maxJobs) ? { maxJobs } : {}),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
    // A signal-terminated worker keeps the conventional shell status.
    if (stoppedBy !== undefined && process.exitCode === undefined) {
      process.exitCode = stoppedBy === "SIGINT" ? 130 : 143;
    }
  }
});

const govCommand = program.command("gov").description("governance chain and watermark");

const govStatusCommand = govCommand
  .command("status")
  .description("report governance chain verification and trust level")
  .option("--scope-key <key>", "repository scope key")
  .option("--cwd <path>", "working directory", process.cwd());
govStatusCommand.action(() => {
  const options = govStatusCommand.opts<{ scopeKey?: string; cwd: string }>();
  runGovStatus({
    cwd: resolve(options.cwd),
    ...(options.scopeKey !== undefined ? { scopeKey: options.scopeKey } : {}),
  });
});

const govWatermarkCommand = govCommand
  .command("watermark")
  .description("GovernanceWatermark (GOV-010)");

const govWatermarkAdvanceCommand = govWatermarkCommand
  .command("advance")
  .description("update watermark to the current verified chain head")
  .option("--scope-key <key>", "repository scope key")
  .option("--cwd <path>", "working directory", process.cwd());
govWatermarkAdvanceCommand.action(() => {
  const options = govWatermarkAdvanceCommand.opts<{ scopeKey?: string; cwd: string }>();
  try {
    runGovWatermarkAdvance({
      cwd: resolve(options.cwd),
      ...(options.scopeKey !== undefined ? { scopeKey: options.scopeKey } : {}),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const memoryCommand = program.command("memory").description("Git canonical memory under .schnee/");

const memoryCommitCommand = memoryCommand
  .command("commit")
  .description("path-limited git commit for Schnee memory files (GOV-006)")
  .requiredOption("-m, --message <text>", "commit message")
  .argument("<paths...>", "files under .schnee/ (repo-relative or absolute)")
  .option("--cwd <path>", "working directory", process.cwd());
memoryCommitCommand.action(() => {
  const options = memoryCommitCommand.opts<{ message: string; cwd: string }>();
  const paths = memoryCommitCommand.args as string[];
  try {
    runMemoryCommit({ cwd: resolve(options.cwd), message: options.message, paths });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const evalCommand = program
  .command("eval")
  .description("run the P0-mini RecallBench")
  .option("--k <n>", "number of results to evaluate", "10")
  .option("--out <dir>", "write JSON and Markdown reports to this directory")
  .option("--cwd <path>", "working directory", process.cwd());
evalCommand
  .option("--dense", "run dense arm comparison with configured embedding model")
  .action(async () => {
    const options = evalCommand.opts<{
      k: string;
      out?: string;
      cwd: string;
      dense?: boolean;
    }>();
    const result = await runEval({
      cwd: resolve(options.cwd),
      k: Number.parseInt(options.k, 10),
      ...(options.out ? { outDir: resolve(options.out) } : {}),
      ...(options.dense ? { dense: true } : {}),
    });
    console.log(result.markdown);
    process.exitCode = result.ok ? 0 : 1;
  });

const adaptiveCommand = program
  .command("adaptive")
  .description("versioned adaptive search settings with an evaluation gate (ADAPT-002/003)");

const adaptiveInitCommand = adaptiveCommand
  .command("init")
  .description("create the versioned adaptive settings history")
  .option("--cwd <path>", "working directory", process.cwd());
adaptiveInitCommand.action(() => {
  try {
    runAdaptiveInit({ cwd: resolve(adaptiveInitCommand.opts<{ cwd: string }>().cwd) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const adaptiveHistoryCommand = adaptiveCommand
  .command("history")
  .description("list every version with its rationale")
  .option("--cwd <path>", "working directory", process.cwd());
adaptiveHistoryCommand.action(() => {
  try {
    runAdaptiveHistory({ cwd: resolve(adaptiveHistoryCommand.opts<{ cwd: string }>().cwd) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const adaptiveStatusCommand = adaptiveCommand
  .command("status")
  .description("show the effective adaptive configuration")
  .option("--cwd <path>", "working directory", process.cwd());
adaptiveStatusCommand.action(() => {
  try {
    runAdaptiveStatus({ cwd: resolve(adaptiveStatusCommand.opts<{ cwd: string }>().cwd) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const adaptiveProposeCommand = adaptiveCommand
  .command("propose")
  .description("add a candidate configuration (never active by itself)")
  .requiredOption("--profiles <file>", "JSON object of query class → profile")
  .requiredOption("--reason <text>", "why this candidate exists")
  .option("--cwd <path>", "working directory", process.cwd());
adaptiveProposeCommand.action(() => {
  const options = adaptiveProposeCommand.opts<{ profiles: string; reason: string; cwd: string }>();
  try {
    runAdaptivePropose({
      cwd: resolve(options.cwd),
      profilesFile: resolve(options.profiles),
      reason: options.reason,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const adaptiveActivateCommand = adaptiveCommand
  .command("activate")
  .description("run the RecallBench dev gate and activate only if it passes")
  .option("--cwd <path>", "working directory", process.cwd());
adaptiveActivateCommand.action(() => {
  const options = adaptiveActivateCommand.opts<{ cwd: string }>();
  try {
    const result = runAdaptiveActivate({ cwd: resolve(options.cwd) });
    if (!result.activated) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const adaptiveRollbackCommand = adaptiveCommand
  .command("rollback")
  .argument("<version>", "version to restore")
  .description("restore an earlier version as a new one, keeping the history")
  .requiredOption("--reason <text>", "why the rollback happens")
  .option("--cwd <path>", "working directory", process.cwd());
adaptiveRollbackCommand.action(() => {
  const options = adaptiveRollbackCommand.opts<{ reason: string; cwd: string }>();
  const rawVersion = adaptiveRollbackCommand.args[0] ?? "";
  const version = /^\d+$/.test(rawVersion) ? Number(rawVersion) : Number.NaN;
  try {
    if (!Number.isInteger(version)) throw new Error(`invalid version: ${rawVersion}`);
    runAdaptiveRollback({ cwd: resolve(options.cwd), version, reason: options.reason });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const adaptiveEvaluateCommand = adaptiveCommand
  .command("evaluate")
  .description("compare the fixed and adaptive configurations on RecallBench dev")
  .option("--out <dir>", "write JSON and Markdown reports to this directory")
  .option("--cwd <path>", "working directory", process.cwd());
adaptiveEvaluateCommand.action(() => {
  const options = adaptiveEvaluateCommand.opts<{ out?: string; cwd: string }>();
  try {
    runAdaptiveEvaluate({
      cwd: resolve(options.cwd),
      ...(options.out ? { outDir: resolve(options.out) } : {}),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const connectCommand = program
  .command("connect")
  .description("register SchneeLearning with client integrations");

const codexMcpCommand = connectCommand
  .command("codex-mcp")
  .description(`register the MCP server in ${".codex/config.toml"} (CLNT-CX-034)`)
  .option("--write", "write the registration instead of only previewing it", false)
  .option("--command <exe>", "executable Codex should start", "schnee")
  .option("--cwd <path>", "working directory", process.cwd());
codexMcpCommand.action(() => {
  const options = codexMcpCommand.opts<{ write: boolean; command: string; cwd: string }>();
  try {
    const registration = previewCodexMcpRegistration(resolve(options.cwd), {
      command: options.command,
    });
    console.log(`config: ${registration.path}`);
    console.log(`action: ${registration.action}`);
    if (registration.existingServers.length > 0) {
      console.log(`existing servers (untouched): ${registration.existingServers.join(", ")}`);
    }
    if (registration.content !== undefined) {
      console.log("");
      console.log(registration.content.trimEnd());
    }
    if (options.write) {
      const result = applyCodexMcpRegistration(resolve(options.cwd), {
        command: options.command,
        consent: true,
      });
      console.log(result.written ? "written" : `not written: ${result.reason}`);
    } else if (registration.content !== undefined) {
      console.log("");
      console.log("preview only; re-run with --write to apply");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const analyticsCommand = program
  .command("analytics")
  .description("aggregate local learning metrics (read-only)");

const analyticsReportCommand = analyticsCommand
  .command("report")
  .description("print the analytics report as Markdown or JSON")
  .option("--from <iso>", "inclusive period start (default: 30 days before --to)")
  .option("--to <iso>", "exclusive period end (default: now)")
  .option("--scope-key <key>", "scope to aggregate (default: from config)")
  .option("--out <dir>", "write JSON and Markdown reports to this directory")
  .option("--json", "print JSON instead of Markdown", false)
  .option("--cwd <path>", "working directory", process.cwd());
analyticsReportCommand.action(() => {
  const options = analyticsReportCommand.opts<{
    from?: string;
    to?: string;
    scopeKey?: string;
    out?: string;
    json: boolean;
    cwd: string;
  }>();
  try {
    const result = runAnalyticsReport({
      cwd: resolve(options.cwd),
      ...(options.from !== undefined ? { from: options.from } : {}),
      ...(options.to !== undefined ? { to: options.to } : {}),
      ...(options.scopeKey !== undefined ? { scopeKey: options.scopeKey } : {}),
      ...(options.out !== undefined ? { outDir: resolve(options.cwd, options.out) } : {}),
    });
    console.log(options.json ? result.json : result.markdown);
    if (result.reportPath) console.error(`written: ${result.reportPath}`);
    if (result.markdownPath) console.error(`written: ${result.markdownPath}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const dashboardCommand = program
  .command("dashboard")
  .description("serve the read-only analytics dashboard on loopback")
  .option("--host <host>", "loopback host", "127.0.0.1")
  .option("--port <n>", "port (0 picks a free one)", "0")
  .option("--token <token>", "bearer token (generated when omitted)")
  .option("--csrf-token <token>", "CSRF header value (generated when omitted)")
  .option("--scope-key <key>", "scope to aggregate (default: from config)")
  .option("--cwd <path>", "working directory", process.cwd());
dashboardCommand.action(async () => {
  const options = dashboardCommand.opts<{
    host: string;
    port: string;
    token?: string;
    csrfToken?: string;
    scopeKey?: string;
    cwd: string;
  }>();
  try {
    if (!/^\d+$/.test(options.port)) throw new Error(`invalid port: ${options.port}`);
    const port = Number(options.port);
    if (port > 65535) throw new Error(`invalid port: ${options.port}`);
    const server = await runAnalyticsDashboard({
      cwd: resolve(options.cwd),
      host: options.host,
      port,
      ...(options.token !== undefined ? { token: options.token } : {}),
      ...(options.csrfToken !== undefined ? { csrfToken: options.csrfToken } : {}),
      ...(options.scopeKey !== undefined ? { scopeKey: options.scopeKey } : {}),
    });
    console.log(`dashboard: ${server.url}`);
    // Tokens go to stderr so piped stdout logs never capture them.
    console.error(`token: ${server.token}`);
    console.error(`csrf: ${server.csrfToken}`);
    console.error("send both headers: authorization: Bearer <token>, x-schnee-csrf: <csrf>");
    console.log("read-only; press Ctrl+C to stop");
    await new Promise<void>((resolve) => {
      process.once("SIGINT", () => resolve());
      process.once("SIGTERM", () => resolve());
    });
    await server.close();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const opencodeMcpCommand = connectCommand
  .command("opencode-mcp")
  .description(`register the MCP server in ${OPENCODE_CONFIG_FILE}`)
  .option("--write", "write the registration instead of only previewing it", false)
  .option("--command <exe>", "executable OpenCode should start", "schnee")
  .option("--cwd <path>", "working directory", process.cwd());
opencodeMcpCommand.action(() => {
  const options = opencodeMcpCommand.opts<{ write: boolean; command: string; cwd: string }>();
  try {
    const registration = previewOpencodeMcpRegistration(resolve(options.cwd), {
      command: options.command,
    });
    console.log(`config: ${registration.path}`);
    console.log(`action: ${registration.action}`);
    if (registration.existingServers.length > 0) {
      console.log(`existing servers (untouched): ${registration.existingServers.join(", ")}`);
    }
    // Only the new entry is echoed: the existing file may hold API keys.
    if (registration.action !== "already-registered") {
      console.log(`mcp.${SCHNEE_MCP_SERVER}: ${JSON.stringify(registration.entry)}`);
    }
    if (options.write) {
      const result = applyOpencodeMcpRegistration(resolve(options.cwd), {
        command: options.command,
        consent: true,
      });
      console.log(result.written ? "written" : `not written: ${result.reason}`);
    } else if (registration.action !== "already-registered") {
      console.log("");
      console.log("preview only; re-run with --write to apply");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const claudeMcpCommand = connectCommand
  .command("claude-mcp")
  .description(`register the MCP server in ${CLAUDE_MCP_CONFIG_FILE}`)
  .option("--write", "write the registration instead of only previewing it", false)
  .option("--command <exe>", "executable Claude Code should start", "schnee")
  .option("--cwd <path>", "working directory", process.cwd());
claudeMcpCommand.action(() => {
  const options = claudeMcpCommand.opts<{ write: boolean; command: string; cwd: string }>();
  try {
    const registration = previewClaudeCodeMcpRegistration(resolve(options.cwd), {
      command: options.command,
    });
    console.log(`config: ${registration.path}`);
    console.log(`action: ${registration.action}`);
    if (registration.existingServers.length > 0) {
      console.log(`existing servers (untouched): ${registration.existingServers.join(", ")}`);
    }
    if (registration.action !== "already-registered") {
      console.log(`mcpServers.schnee: ${JSON.stringify(registration.entry)}`);
    }
    if (options.write) {
      const result = applyClaudeCodeMcpRegistration(resolve(options.cwd), {
        command: options.command,
        consent: true,
      });
      console.log(result.written ? "written" : `not written: ${result.reason}`);
    } else if (registration.action !== "already-registered") {
      console.log("");
      console.log("preview only; re-run with --write to apply");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

const mcpCommand = program
  .command("mcp")
  .description("serve MCP search and knowledge tools over stdio")
  .option("--cwd <path>", "working directory", process.cwd());
mcpCommand.action(async () => {
  const options = mcpCommand.opts<{ cwd: string }>();
  try {
    await runMcp({ cwd: resolve(options.cwd), version: program.version() ?? "0.0.0" });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
});

await program.parseAsync(process.argv);

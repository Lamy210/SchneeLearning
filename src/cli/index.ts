#!/usr/bin/env node
import { resolve } from "node:path";
import { Command } from "commander";
import { runBenchRecall } from "./commands/bench-recall.js";
import { runDoctor } from "./commands/doctor.js";
import { runGovStatus, runGovWatermarkAdvance } from "./commands/gov.js";
import { runHooksInstall, runHooksPreflight } from "./commands/hooks.js";
import { runInit } from "./commands/init.js";
import { runMcp } from "./commands/mcp.js";
import { runMemoryCommit } from "./commands/memory-commit.js";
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
  .option("--cwd <path>", "working directory", process.cwd());
doctorCommand.action(() => {
  const options = doctorCommand.opts<{ cwd: string }>();
  const report = runDoctor({ cwd: resolve(options.cwd) });
  for (const check of report.checks) {
    const mark = check.ok ? "ok" : check.blocking ? "FAIL" : "warn";
    console.log(`${mark.padEnd(4)} ${check.name.padEnd(9)} ${check.detail}`);
  }
  process.exitCode = report.ok ? 0 : 1;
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
syncCommand.action(() => {
  const options = syncCommand.opts<{ rebuild: boolean; cwd: string }>();
  try {
    runSync({ cwd: resolve(options.cwd), rebuild: options.rebuild === true });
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
  .option("--cwd <path>", "working directory", process.cwd());
workerCommand.action(async () => {
  const options = workerCommand.opts<{ once: boolean; maxJobs?: string; cwd: string }>();
  const maxJobs = options.maxJobs !== undefined ? Number(options.maxJobs) : undefined;
  try {
    await runWorker({
      cwd: resolve(options.cwd),
      once: options.once === true,
      ...(maxJobs !== undefined && Number.isFinite(maxJobs) ? { maxJobs } : {}),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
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

const benchCommand = program.command("bench").description("RecallBench and LearningBench harness");

const benchRecallCommand = benchCommand
  .command("recall")
  .description("run RecallBench (p0-mini in-repo dataset)")
  .option("--suite <name>", "dataset suite", "p0-mini")
  .option("-k, --k <n>", "top-K for metrics", "10")
  .option("--out <dir>", "output directory", "results/recall")
  .option("--cwd <path>", "working directory (reserved)", process.cwd());
benchRecallCommand.action(() => {
  const options = benchRecallCommand.opts<{ suite: string; k: string; out: string; cwd: string }>();
  const suite = options.suite as "p0-mini" | "full";
  const k = Number(options.k);
  const outDir = resolve(options.cwd, options.out);
  if (!Number.isFinite(k) || k < 1) {
    console.error("invalid --k");
    process.exitCode = 2;
    return;
  }
  try {
    const result = runBenchRecall({ suite, k, outDir });
    console.log(`json: ${result.jsonPath}`);
    console.log(`markdown: ${result.markdownPath}`);
    console.log(`pass: ${result.pass}`);
    if (!result.pass) process.exitCode = 1;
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

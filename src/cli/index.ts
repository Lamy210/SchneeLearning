#!/usr/bin/env node
import { resolve } from "node:path";
import { Command } from "commander";
import { runDoctor } from "./commands/doctor.js";
import { runInit } from "./commands/init.js";
import { runMcp } from "./commands/mcp.js";
import { parseChecks, runVerifyAttest, runVerifyCheck } from "./commands/verify.js";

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

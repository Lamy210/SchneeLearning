import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, availableParallelism, platform } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { canonicalJson, sha256 } from "../shared/hash.js";
import { newId } from "../shared/ids.js";

export interface CheckResult {
  name: string;
  command: string;
  exitCode: number;
  durationMs: number;
  outputDigest: string;
}

export interface AttestationSubject {
  commit: string;
  treeHash: string;
  dirty: boolean;
  worktreeDiffDigest?: string;
  configDigest: string;
}

export interface VerificationAttestation {
  schemaVersion: 1;
  id: string;
  subject: AttestationSubject;
  createdAt: string;
  environment: {
    os: string;
    arch: string;
    node: string;
    bun?: string;
    packageManager: string;
  };
  toolVersions: Record<string, string>;
  checks: CheckResult[];
  result: "passed" | "failed";
  contentHash: string;
}

const CONFIG_FILES = ["package.json", "tsconfig.json", "biome.json", ".lefthook.yml"];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

export function computeConfigDigest(cwd: string): string {
  const parts: string[] = [];
  for (const file of CONFIG_FILES) {
    const path = join(cwd, file);
    if (existsSync(path)) parts.push(`${file}\0${readFileSync(path, "utf8")}`);
  }
  return sha256(parts.join("\0"));
}

export function computeSubject(cwd: string): AttestationSubject {
  const commit = git(cwd, ["rev-parse", "HEAD"]);
  const treeHash = git(cwd, ["rev-parse", "HEAD^{tree}"]);
  const status = git(cwd, ["status", "--porcelain"]);
  const dirty = status.length > 0;
  const subject: AttestationSubject = {
    commit,
    treeHash,
    dirty,
    configDigest: computeConfigDigest(cwd),
  };
  if (dirty) {
    const diff = git(cwd, ["diff", "HEAD"]);
    const untracked = git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
    const files = untracked.split("\0").filter(Boolean).sort();
    const untrackedDigest = files
      .map((file) => `${file}:${sha256(readFileSync(join(cwd, file)))}`)
      .join("\n");
    subject.worktreeDiffDigest = sha256(`${diff}\n${status}\n${untrackedDigest}`);
  }
  return subject;
}

function bunVersion(): string | undefined {
  const result = spawnSync("bun", ["--version"], { encoding: "utf8" });
  if (result.status !== 0) return undefined;
  return result.stdout.trim();
}

function toolVersions(cwd: string): Record<string, string> {
  const versions: Record<string, string> = { node: process.version };
  const bun = bunVersion();
  if (bun) versions.bun = bun;
  const packagePath = join(cwd, "package.json");
  if (existsSync(packagePath)) {
    const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    for (const [name, version] of Object.entries({
      ...pkg.dependencies,
      ...pkg.devDependencies,
    })) {
      versions[name] = version;
    }
  }
  return versions;
}

export function runChecks(cwd: string, names: string[]): CheckResult[] {
  return names.map((name) => {
    const command = `bun run ${name}`;
    const start = Date.now();
    const result = spawnSync("bun", ["run", name], { cwd, encoding: "utf8" });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    return {
      name,
      command,
      exitCode: result.status ?? 1,
      durationMs: Date.now() - start,
      outputDigest: sha256(output),
    };
  });
}

export function createAttestation(cwd: string, checkNames: string[]): VerificationAttestation {
  const before = computeSubject(cwd);
  const checks = runChecks(cwd, checkNames);
  const after = computeSubject(cwd);
  const stable = compareSubjects(before, after).length === 0;
  const subject = stable ? before : after;
  const bun = bunVersion();
  const environment: VerificationAttestation["environment"] = {
    os: platform(),
    arch: arch(),
    node: process.version,
    packageManager: "bun",
  };
  if (bun) environment.bun = bun;
  const base = {
    schemaVersion: 1 as const,
    id: newId("vr"),
    subject,
    createdAt: new Date().toISOString(),
    environment,
    toolVersions: toolVersions(cwd),
    checks,
    result:
      checks.length > 0 && stable && checks.every((check) => check.exitCode === 0)
        ? ("passed" as const)
        : ("failed" as const),
  };
  return { ...base, contentHash: sha256(canonicalJson(base)) };
}

export function defaultAttestationPath(cwd: string, commit: string): string {
  return join(cwd, ".schnee", "local", "verify", `${commit}.json`);
}

export function writeAttestation(path: string, attestation: VerificationAttestation): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(attestation, null, 2)}\n`);
}

const subjectSchema = z.object({
  commit: z.string().min(1),
  treeHash: z.string().min(1),
  dirty: z.boolean(),
  worktreeDiffDigest: z.string().optional(),
  configDigest: z.string(),
});

const attestationSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  subject: subjectSchema,
  createdAt: z.string(),
  environment: z.object({
    os: z.string(),
    arch: z.string(),
    node: z.string(),
    bun: z.string().optional(),
    packageManager: z.string(),
  }),
  toolVersions: z.record(z.string(), z.string()),
  checks: z.array(
    z.object({
      name: z.string(),
      command: z.string(),
      exitCode: z.number().int(),
      durationMs: z.number().int().nonnegative(),
      outputDigest: z.string(),
    }),
  ),
  result: z.enum(["passed", "failed"]),
  contentHash: z.string(),
});

export function readAttestation(path: string): VerificationAttestation {
  return attestationSchema.parse(
    JSON.parse(readFileSync(path, "utf8")),
  ) as unknown as VerificationAttestation;
}

export function compareSubjects(
  expected: AttestationSubject,
  actual: AttestationSubject,
): string[] {
  const mismatches: string[] = [];
  if (expected.commit !== actual.commit) mismatches.push("commit");
  if (expected.treeHash !== actual.treeHash) mismatches.push("treeHash");
  if (expected.dirty !== actual.dirty) mismatches.push("dirty");
  if ((expected.worktreeDiffDigest ?? null) !== (actual.worktreeDiffDigest ?? null)) {
    mismatches.push("worktreeDiffDigest");
  }
  if (expected.configDigest !== actual.configDigest) mismatches.push("configDigest");
  return mismatches;
}

export interface AttestationCheck {
  ok: boolean;
  mismatches: string[];
}

export function checkAttestation(
  cwd: string,
  attestation: VerificationAttestation,
): AttestationCheck {
  const mismatches = compareSubjects(attestation.subject, computeSubject(cwd));
  const { contentHash: storedHash, ...base } = attestation;
  if (sha256(canonicalJson(base)) !== storedHash) mismatches.push("contentHash");
  if (attestation.result !== "passed") mismatches.push("result");
  const expected =
    attestation.checks.length > 0 && attestation.checks.every((check) => check.exitCode === 0)
      ? "passed"
      : "failed";
  if (attestation.result !== expected) mismatches.push("result-consistency");
  const parallelism = availableParallelism();
  if (parallelism < 1) mismatches.push("parallelism");
  return { ok: mismatches.length === 0, mismatches };
}

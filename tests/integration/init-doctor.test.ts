import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runDoctor } from "../../src/cli/commands/doctor.js";
import { runInit } from "../../src/cli/commands/init.js";
import { MIGRATIONS, openDatabase, schemaVersion } from "../../src/memory/local/db.js";
import { activateKnowledgeWithApproval } from "../helpers/approve-knowledge-fixture.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("init", () => {
  it("creates config and database idempotently", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-init-"));
    const first = runInit({ cwd: dir });
    expect(first.createdConfig).toBe(true);
    expect(existsSync(first.configPath)).toBe(true);
    expect(existsSync(first.databasePath)).toBe(true);

    const db = openDatabase(first.databasePath);
    expect(schemaVersion(db)).toBe(MIGRATIONS.at(-1)?.id);
    db.close();

    const second = runInit({ cwd: dir });
    expect(second.createdConfig).toBe(false);
    expect(second.applied).toEqual([]);
  });

  it("passes blocking doctor checks after init", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-init-"));
    runInit({ cwd: dir });
    const report = runDoctor({ cwd: dir });
    const blocking = report.checks.filter((check) => check.blocking);
    expect(blocking.every((check) => check.ok)).toBe(true);
    expect(report.ok).toBe(true);
  });
});

describe("permissions and broken state", () => {
  it("restricts the local directory and database", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-init-"));
    const result = runInit({ cwd: dir });
    expect(statSync(join(dir, ".schnee")).mode & 0o777).toBe(0o700);
    expect(statSync(result.databasePath).mode & 0o777).toBe(0o600);
  });

  it("reports a broken database instead of crashing", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-init-"));
    mkdirSync(join(dir, ".schnee", "local"), { recursive: true });
    writeFileSync(join(dir, ".schnee", "local", "schnee.db"), "not a database");
    const report = runDoctor({ cwd: dir });
    expect(report.ok).toBe(false);
    expect(report.checks.find((check) => check.name === "database")?.ok).toBe(false);
  });
});

describe("doctor --verify-git (task 5.3)", () => {
  it("reports governance chain valid when chain is intact", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-doctor-gov-"));
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["checkout", "-b", "main"], { cwd: dir, stdio: "ignore" });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
      { cwd: dir, stdio: "ignore" },
    );
    runInit({ cwd: dir });
    writeFileSync(join(dir, ".gitignore"), ".schnee/local/\n");
    execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });

    const scopeKey = "Lamy210__SchneeLearning";
    const knId = "kn_00000000000000000000000040" as const;
    const record = {
      schemaVersion: 1 as const,
      id: knId,
      kind: "lesson" as const,
      scope: { level: "repository" as const, orgId: "Lamy210", repoId: "SchneeLearning" },
      generatedBy: { principalId: "pr_local" },
      title: "doctor verify-git test",
      statement: "governance chain verification via doctor",
      confidence: 0.75,
      risk: "R0" as const,
      status: "proposed" as const,
      approvalEpoch: 0,
      version: 1,
      supersedes: [] as string[],
      related: [] as string[],
      contradicts: [] as string[],
      evidence: [{ type: "event" as const, id: "ev_00000000000000000000000003" }],
      durability: "persistent" as const,
      sourceEvents: [] as string[],
      text: {
        original: "governance chain verification via doctor",
        normalized: "governance chain verification via doctor",
        language: "en" as const,
        spans: [],
        segments: [],
        translations: [],
        aliases: [],
        termRefs: [],
      },
      tags: [] as string[],
      createdAt: "2026-12-31T00:00:00.000Z",
      updatedAt: "2026-12-31T00:00:00.000Z",
      classification: "D0" as const,
      contentHash: "c".repeat(64),
    };
    activateKnowledgeWithApproval({
      cwd: dir,
      scopeKey,
      record,
      advanceWatermark: true,
    });

    const report = runDoctor({ cwd: dir, verifyGit: true });
    const chainCheck = report.checks.find((c) => c.name === "git-chain");
    expect(chainCheck).toBeDefined();
    expect(chainCheck!.ok).toBe(true);
    expect(chainCheck!.detail).toBe("valid");

    const trustCheck = report.checks.find((c) => c.name === "git-trust");
    expect(trustCheck).toBeDefined();
    expect(trustCheck!.ok).toBe(true);
  });

  it("reports governance chain invalid when tampered", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-doctor-gov-bad-"));
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["checkout", "-b", "main"], { cwd: dir, stdio: "ignore" });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/Lamy210/SchneeLearning.git"],
      { cwd: dir, stdio: "ignore" },
    );
    runInit({ cwd: dir });
    writeFileSync(join(dir, ".gitignore"), ".schnee/local/\n");
    execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });

    const scopeKey = "Lamy210__SchneeLearning";
    const knId = "kn_00000000000000000000000041" as const;
    const record = {
      schemaVersion: 1 as const,
      id: knId,
      kind: "lesson" as const,
      scope: { level: "repository" as const, orgId: "Lamy210", repoId: "SchneeLearning" },
      generatedBy: { principalId: "pr_local" },
      title: "doctor verify-git tamper test",
      statement: "tampered governance chain",
      confidence: 0.75,
      risk: "R0" as const,
      status: "proposed" as const,
      approvalEpoch: 0,
      version: 1,
      supersedes: [] as string[],
      related: [] as string[],
      contradicts: [] as string[],
      evidence: [{ type: "event" as const, id: "ev_00000000000000000000000004" }],
      durability: "persistent" as const,
      sourceEvents: [] as string[],
      text: {
        original: "tampered governance chain",
        normalized: "tampered governance chain",
        language: "en" as const,
        spans: [],
        segments: [],
        translations: [],
        aliases: [],
        termRefs: [],
      },
      tags: [] as string[],
      createdAt: "2026-12-31T00:00:00.000Z",
      updatedAt: "2026-12-31T00:00:00.000Z",
      classification: "D0" as const,
      contentHash: "d".repeat(64),
    };
    activateKnowledgeWithApproval({
      cwd: dir,
      scopeKey,
      record,
      advanceWatermark: true,
    });

    // Tamper the governance chain by modifying an approval hash.
    const govDir = join(dir, ".schnee", "governance", scopeKey, "approvals");
    const files = readdirSync(govDir).filter((f) => f.endsWith(".json"));
    const firstFile = join(govDir, files[0]!);
    const raw = JSON.parse(readFileSync(firstFile, "utf8")) as Record<string, unknown>;
    raw.hash = "0".repeat(64);
    writeFileSync(firstFile, JSON.stringify(raw));

    const report = runDoctor({ cwd: dir, verifyGit: true });
    const chainCheck = report.checks.find((c) => c.name === "git-chain");
    expect(chainCheck).toBeDefined();
    expect(chainCheck!.ok).toBe(false);
    // Chain failure is blocking for verify-git mode.
    expect(report.ok).toBe(false);
  });

  it("skips git checks without --verify-git flag", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-doctor-nogit-"));
    runInit({ cwd: dir });
    const report = runDoctor({ cwd: dir });
    expect(report.checks.find((c) => c.name === "git-chain")).toBeUndefined();
    expect(report.checks.find((c) => c.name === "git-trust")).toBeUndefined();
    expect(report.checks.find((c) => c.name === "git-ref")).toBeUndefined();
  });
});

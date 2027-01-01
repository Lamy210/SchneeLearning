import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadGovernanceChain } from "../../src/governance/chain.js";
import { revokeGrant, revokePrincipalGrants } from "../../src/governance/grants.js";
import { contentHash } from "../../src/shared/hash.js";
import type { ScopeGrant } from "../../src/shared/schemas.js";

function setupGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "schnee-grant-revoke-"));
  execSync("git init -b main", { cwd: dir, stdio: "ignore" });
  execSync('git config user.email "test@test.com"', { cwd: dir, stdio: "ignore" });
  execSync('git config user.name "Test"', { cwd: dir, stdio: "ignore" });
  // Create .schnee structure
  mkdirSync(join(dir, ".schnee", "governance", "TestOrg__TestRepo", "grants"), {
    recursive: true,
  });
  mkdirSync(join(dir, ".schnee", "governance", "TestOrg__TestRepo", "approvals"), {
    recursive: true,
  });
  mkdirSync(join(dir, ".schnee", "governance", "TestOrg__TestRepo", "revocations"), {
    recursive: true,
  });
  return dir;
}

function makeGrant(grantId: string, principalId: string): ScopeGrant {
  const body = {
    schemaVersion: 1 as const,
    id: grantId,
    granteePrincipalId: principalId,
    scope: { level: "repository" as const, orgId: "TestOrg", repoId: "TestRepo" },
    actions: ["write" as const],
    version: 1,
    approvalEpoch: 0,
    grantedBy: principalId,
    grantedAt: "2027-01-01T00:00:00.000Z",
  };
  return { ...body, contentHash: contentHash(body) } as ScopeGrant;
}

describe("revokeGrant", () => {
  it("sets revokedAt and appends a revocation record", () => {
    const cwd = setupGitRepo();
    const scopeKey = "TestOrg__TestRepo";
    const grantId = "sg_00000000000000000000000001";
    const grant = makeGrant(grantId, "pr_local_abc");
    const grantPath = join(cwd, ".schnee", "governance", scopeKey, "grants", `${grantId}.json`);
    writeFileSync(grantPath, JSON.stringify(grant));

    const result = revokeGrant({
      cwd,
      scopeKey,
      grantId,
      reasonCode: "security",
      revokedBy: { type: "policy", id: "admin", principalId: "pr_admin" },
    });

    expect(result).toBe(true);

    // Verify file updated
    const updated = JSON.parse(readFileSync(grantPath, "utf8")) as ScopeGrant;
    expect(updated.revokedAt).toBeDefined();
    expect(typeof updated.revokedAt).toBe("string");

    // Verify chain entry
    const chain = loadGovernanceChain(cwd, scopeKey);
    const revocations = chain.filter((e) => e.kind === "revocation");
    expect(revocations).toHaveLength(1);
    expect(revocations[0]!.record.subject.type).toBe("scope-grant");
    expect(revocations[0]!.record.subject.id).toBe(grantId);
  });

  it("is idempotent on already-revoked grants", () => {
    const cwd = setupGitRepo();
    const scopeKey = "TestOrg__TestRepo";
    const grantId = "sg_00000000000000000000000002";
    const grant = makeGrant(grantId, "pr_local_def");
    const grantPath = join(cwd, ".schnee", "governance", scopeKey, "grants", `${grantId}.json`);
    writeFileSync(grantPath, JSON.stringify(grant));

    const revokedBy = { type: "policy" as const, id: "admin", principalId: "pr_admin" };
    revokeGrant({ cwd, scopeKey, grantId, reasonCode: "security", revokedBy });
    const second = revokeGrant({
      cwd,
      scopeKey,
      grantId,
      reasonCode: "security",
      revokedBy,
    });

    expect(second).toBe(false);

    // Only one revocation in chain
    const chain = loadGovernanceChain(cwd, scopeKey);
    const revocations = chain.filter((e) => e.kind === "revocation");
    expect(revocations).toHaveLength(1);
  });

  it("returns false for non-existent grant", () => {
    const cwd = setupGitRepo();

    const result = revokeGrant({
      cwd,
      scopeKey: "TestOrg__TestRepo",
      grantId: "sg_00000000000000000000000099",
      reasonCode: "obsolete",
      revokedBy: { type: "policy", id: "admin", principalId: "pr_admin" },
    });

    expect(result).toBe(false);
  });
});

describe("revokePrincipalGrants", () => {
  it("revokes all grants for the target principal", () => {
    const cwd = setupGitRepo();
    const scopeKey = "TestOrg__TestRepo";
    const principalId = "pr_local_target";
    const grantsDir = join(cwd, ".schnee", "governance", scopeKey, "grants");

    // Create two grants for the target principal
    const g1 = makeGrant("sg_00000000000000000000000010", principalId);
    const g2 = makeGrant("sg_00000000000000000000000011", principalId);
    // Create one grant for a different principal
    const g3 = makeGrant("sg_00000000000000000000000012", "pr_local_other");

    writeFileSync(join(grantsDir, "sg_00000000000000000000000010.json"), JSON.stringify(g1));
    writeFileSync(join(grantsDir, "sg_00000000000000000000000011.json"), JSON.stringify(g2));
    writeFileSync(join(grantsDir, "sg_00000000000000000000000012.json"), JSON.stringify(g3));

    const count = revokePrincipalGrants({
      cwd,
      scopeKey,
      principalId,
      reasonCode: "security",
      revokedBy: { type: "policy", id: "admin", principalId: "pr_admin" },
    });

    expect(count).toBe(2);

    // Verify other principal's grant is untouched
    const otherGrant = JSON.parse(
      readFileSync(join(grantsDir, "sg_00000000000000000000000012.json"), "utf8"),
    ) as ScopeGrant;
    expect(otherGrant.revokedAt).toBeUndefined();

    // Chain has exactly 2 revocations
    const chain = loadGovernanceChain(cwd, scopeKey);
    const revocations = chain.filter((e) => e.kind === "revocation");
    expect(revocations).toHaveLength(2);
  });
});

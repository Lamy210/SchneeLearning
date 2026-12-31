import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approvalRecordHash } from "../../src/governance/approval-hash.js";
import {
  appendApprovalRecord,
  appendRevocationRecord,
  commitGovernanceChain,
  subjectGovernanceState,
  verifyGovernanceChain,
} from "../../src/governance/chain.js";
import { approvalRecordPath } from "../../src/memory/git/paths.js";
import { canonicalJson } from "../../src/shared/hash.js";
import { type ApprovalRecord, approvalRecordSchema } from "../../src/shared/schemas.js";

let dir: string | undefined;
const SCOPE = "org-a__repo-a";
const SUBJECT = {
  type: "knowledge" as const,
  id: "kn_00000000000000000000000001",
  version: 1,
  contentHash: "a".repeat(64),
  manifestDigest: "b".repeat(64),
};

function approvalDraft(
  overrides: Partial<ApprovalRecord> = {},
): Omit<ApprovalRecord, "hash" | "chainPosition" | "prevHash"> {
  return {
    schemaVersion: 1,
    id: "ap_00000000000000000000000001",
    subject: SUBJECT,
    approvalEpoch: 0,
    decision: "approved",
    risk: "R0",
    approver: {
      type: "human",
      id: "human-1",
      principalId: "pr_local",
      role: "owner",
      requestedRole: "owner",
    },
    rationale: "deterministic test approval",
    evidence: [],
    createdAt: "2026-12-18T04:00:00.000Z",
    expiresAt: "2027-12-18T04:00:00.000Z",
    scopeKey: SCOPE,
    ...overrides,
  };
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("governance chain", () => {
  it("appends and verifies a single approval", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    const result = verifyGovernanceChain(dir as string, SCOPE);
    expect(result.ok).toBe(true);
  });

  it("detects tampered hash fields", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    const record = appendApprovalRecord(dir as string, approvalDraft());
    const path = approvalRecordPath(dir as string, SCOPE, record.id);
    const tampered = JSON.parse(readFileSync(path, "utf8")) as ApprovalRecord;
    tampered.rationale = "mutated";
    writeFileSync(path, `${JSON.stringify(tampered, null, 2)}\n`);
    const result = verifyGovernanceChain(dir as string, SCOPE);
    expect(result.ok).toBe(false);
  });

  it("applies revocation over approval for subject state", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft({ id: "ap_00000000000000000000000002" }));
    appendRevocationRecord(dir as string, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: SUBJECT.id, version: 1 },
      reasonCode: "obsolete",
      reason: "superseded by newer guidance",
      revokedBy: { type: "human", id: "human-1", principalId: "pr_local" },
      createdAt: "2026-12-18T04:01:00.000Z",
      scopeKey: SCOPE,
    });
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
      }),
    ).toBe("revoked");
  });

  it("returns none when the chain fails verification", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    const record = appendApprovalRecord(dir as string, approvalDraft());
    const path = approvalRecordPath(dir as string, SCOPE, record.id);
    const tampered = JSON.parse(readFileSync(path, "utf8")) as ApprovalRecord;
    tampered.rationale = "mutated";
    writeFileSync(path, `${JSON.stringify(tampered, null, 2)}\n`);
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
      }),
    ).toBe("none");
  });

  it("ignores expired approvals", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, {
      ...approvalDraft({ id: "ap_00000000000000000000000004" }),
      expiresAt: "2020-01-01T00:00:00.000Z",
    });
    expect(
      subjectGovernanceState(
        dir as string,
        SCOPE,
        { type: "knowledge", id: SUBJECT.id, version: 1 },
        { now: () => new Date("2026-12-18T00:00:00.000Z") },
      ),
    ).toBe("none");
  });

  it("requires version when the stored subject is versioned", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft({ id: "ap_00000000000000000000000005" }));
    expect(
      subjectGovernanceState(dir as string, SCOPE, { type: "knowledge", id: SUBJECT.id }),
    ).toBe("none");
  });

  it("rejects secret-like payloads before write", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    expect(() =>
      appendApprovalRecord(dir as string, {
        ...approvalDraft({ id: "ap_00000000000000000000000003" }),
        rationale: "token=ghp_1234567890abcdefghijklmnop",
      }),
    ).toThrow(/D3/);
  });

  it("returns approved when contentHash matches the approval subject (GOV-003)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
        contentHash: SUBJECT.contentHash,
      }),
    ).toBe("approved");
  });

  it("returns none when contentHash differs from the approval subject (GOV-003)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
        contentHash: "c".repeat(64),
      }),
    ).toBe("none");
  });

  it("returns none when contentHash is omitted for an approval check (GOV-003 strict)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
      }),
    ).toBe("none");
  });

  it("applies revocation regardless of contentHash (GOV-003)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    appendRevocationRecord(dir as string, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: SUBJECT.id, version: 1 },
      reasonCode: "obsolete",
      reason: "superseded by newer guidance",
      revokedBy: { type: "human", id: "human-1", principalId: "pr_local" },
      createdAt: "2026-12-18T04:01:00.000Z",
      scopeKey: SCOPE,
    });
    // Even with matching contentHash, revocation wins
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
        contentHash: SUBJECT.contentHash,
      }),
    ).toBe("revoked");
    // Even with different contentHash, revocation still applies
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
        contentHash: "z".repeat(64),
      }),
    ).toBe("revoked");
  });

  // Task 2.4: field tampering, deletion, reorder, approval/revocation conflict
  it("detects prevHash tampering in a chain entry (task 2.4)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    const second = appendApprovalRecord(
      dir as string,
      approvalDraft({ id: "ap_00000000000000000000000002" }),
    );
    const path = approvalRecordPath(dir as string, SCOPE, second.id);
    const tampered = JSON.parse(readFileSync(path, "utf8")) as ApprovalRecord;
    tampered.prevHash = "f".repeat(64);
    writeFileSync(path, `${JSON.stringify(tampered, null, 2)}\n`);
    const result = verifyGovernanceChain(dir as string, SCOPE);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("prevHash mismatch"))).toBe(true);
  });

  it("detects intermediate record deletion via chain gap (task 2.4)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    const _first = appendApprovalRecord(dir as string, approvalDraft());
    appendApprovalRecord(dir as string, approvalDraft({ id: "ap_00000000000000000000000002" }));
    appendApprovalRecord(dir as string, approvalDraft({ id: "ap_00000000000000000000000003" }));
    // Delete the middle record
    const middlePath = approvalRecordPath(dir as string, SCOPE, "ap_00000000000000000000000002");
    rmSync(middlePath);
    const result = verifyGovernanceChain(dir as string, SCOPE);
    expect(result.ok).toBe(false);
    // The third record's prevHash no longer matches any existing record's hash
    expect(result.errors.some((e) => e.includes("prevHash mismatch"))).toBe(true);
  });

  it("detects reordered records via prevHash chain break (task 2.4)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    const second = appendApprovalRecord(
      dir as string,
      approvalDraft({ id: "ap_00000000000000000000000002" }),
    );
    // Tamper chainPosition to simulate reorder without changing file names
    const path = approvalRecordPath(dir as string, SCOPE, second.id);
    const tampered = JSON.parse(readFileSync(path, "utf8")) as ApprovalRecord;
    tampered.chainPosition = 0;
    writeFileSync(path, `${JSON.stringify(tampered, null, 2)}\n`);
    const result = verifyGovernanceChain(dir as string, SCOPE);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("chainPosition"))).toBe(true);
  });

  it("revocation wins when approval and revocation conflict for same subject (task 2.4 / GOV-004)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    // Approval first, then revocation at next chain position
    appendApprovalRecord(dir as string, approvalDraft());
    appendRevocationRecord(dir as string, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: SUBJECT.id, version: 1 },
      reasonCode: "security",
      reason: "compromised knowledge",
      revokedBy: { type: "human", id: "human-1", principalId: "pr_local" },
      createdAt: "2026-12-18T04:01:00.000Z",
      scopeKey: SCOPE,
    });
    // Even with correct contentHash, revocation takes priority
    const state = subjectGovernanceState(dir as string, SCOPE, {
      type: "knowledge",
      id: SUBJECT.id,
      version: 1,
      contentHash: SUBJECT.contentHash,
    });
    expect(state).toBe("revoked");
  });

  it("approval after revocation does not override revocation (task 2.4 / GOV-004)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    // Revocation first
    appendRevocationRecord(dir as string, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: SUBJECT.id, version: 1 },
      reasonCode: "obsolete",
      reason: "outdated",
      revokedBy: { type: "human", id: "human-1", principalId: "pr_local" },
      createdAt: "2026-12-18T04:00:00.000Z",
      scopeKey: SCOPE,
    });
    // Then approval at later chain position
    appendApprovalRecord(dir as string, approvalDraft());
    // GOV-004: revocation takes priority regardless of chain order
    const state = subjectGovernanceState(dir as string, SCOPE, {
      type: "knowledge",
      id: SUBJECT.id,
      version: 1,
      contentHash: SUBJECT.contentHash,
    });
    expect(state).toBe("revoked");
  });

  // Task 2.5: manifestDigest binding (GOV-011)
  it("returns approved when manifestDigest matches the approval subject (GOV-011)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
        contentHash: SUBJECT.contentHash,
        manifestDigest: SUBJECT.manifestDigest,
      }),
    ).toBe("approved");
  });

  it("returns none when manifestDigest differs from the approval subject (GOV-011)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
        contentHash: SUBJECT.contentHash,
        manifestDigest: "c".repeat(64),
      }),
    ).toBe("none");
  });

  it("ignores manifestDigest when not provided for backward compatibility (GOV-011)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    // Without manifestDigest, only contentHash is checked (existing behavior)
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
        contentHash: SUBJECT.contentHash,
      }),
    ).toBe("approved");
  });

  // Task 3.3: divergent chain detection (GOV-002)
  it("detects divergent chain when two approvals share the same prevHash (task 3.3 / GOV-002)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-div-"));
    // Write a valid genesis approval via the normal path.
    appendApprovalRecord(dir as string, approvalDraft());
    // Write a second genesis (chainPosition=0, prevHash=null) directly to disk.
    // Two records sharing prevHash=null is a fork at the chain root (GOV-002).
    const forkDraft = approvalDraft({ id: "ap_00000000000000000000000099" });
    const withoutHash = {
      ...forkDraft,
      chainPosition: 0,
      prevHash: null,
    };
    const hash = approvalRecordHash(withoutHash);
    const record = { ...withoutHash, hash };
    const parsed = approvalRecordSchema.parse(record);
    const path = approvalRecordPath(dir as string, SCOPE, parsed.id);
    writeFileSync(path, `${canonicalJson(parsed)}\n`);
    const result = verifyGovernanceChain(dir as string, SCOPE);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("divergent chain"))).toBe(true);
  });

  // Task 3.4: atomic governance commits (GOV-012)
  it("commitGovernanceChain returns undefined when no records exist", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-empty-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    const result = commitGovernanceChain(dir as string, SCOPE, "empty commit");
    expect(result).toBeUndefined();
  });

  it("commits approval records atomically via autoCommit (task 3.4 / GOV-012)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-autocommit-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    // First commit to establish HEAD
    writeFileSync(join(dir as string, "README.md"), "init");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir });

    appendApprovalRecord(dir as string, approvalDraft(), { autoCommit: true });
    // Verify the record was committed
    const log = execFileSync("git", ["log", "--oneline", "-1"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    expect(log).toContain("governance: approve knowledge");
  });

  it("does not commit when autoCommit is false (default)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-noautocommit-"));
    execFileSync("git", ["init"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(join(dir as string, "README.md"), "init");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir });

    appendApprovalRecord(dir as string, approvalDraft());
    // The record exists on disk but is neither staged nor committed.
    // git ls-files only lists tracked/staged files; untracked files are absent.
    const tracked = execFileSync("git", ["ls-files"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(tracked).not.toContain(".schnee/governance/");
  });

  it("applies revocation regardless of manifestDigest (GOV-011)", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-gov-"));
    appendApprovalRecord(dir as string, approvalDraft());
    appendRevocationRecord(dir as string, {
      schemaVersion: 1,
      subject: { type: "knowledge", id: SUBJECT.id, version: 1 },
      reasonCode: "security",
      reason: "compromised",
      revokedBy: { type: "human", id: "human-1", principalId: "pr_local" },
      createdAt: "2026-12-18T04:01:00.000Z",
      scopeKey: SCOPE,
    });
    // Even with matching manifestDigest, revocation wins
    expect(
      subjectGovernanceState(dir as string, SCOPE, {
        type: "knowledge",
        id: SUBJECT.id,
        version: 1,
        contentHash: SUBJECT.contentHash,
        manifestDigest: SUBJECT.manifestDigest,
      }),
    ).toBe("revoked");
  });
});

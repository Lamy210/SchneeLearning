import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendApprovalRecord,
  appendRevocationRecord,
  subjectGovernanceState,
  verifyGovernanceChain,
} from "../../src/governance/chain.js";
import { approvalRecordPath } from "../../src/memory/git/paths.js";
import type { ApprovalRecord } from "../../src/shared/schemas.js";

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
});

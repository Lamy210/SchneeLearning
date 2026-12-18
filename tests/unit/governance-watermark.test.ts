import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendApprovalRecord, loadGovernanceChain } from "../../src/governance/chain.js";
import {
  advanceGovernanceWatermark,
  detectChainRollback,
  evaluateGovernanceTrust,
  readGovernanceWatermark,
} from "../../src/governance/watermark.js";
import { approvalRecordPath } from "../../src/memory/git/paths.js";

let dir: string | undefined;
const SCOPE = "org-a__repo-a";
const SUBJECT = {
  type: "knowledge" as const,
  id: "kn_00000000000000000000000001",
  version: 1,
  contentHash: "a".repeat(64),
  manifestDigest: "b".repeat(64),
};

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("GovernanceWatermark", () => {
  it("detects rollback when chain records are removed", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-wm-"));
    appendApprovalRecord(dir as string, {
      schemaVersion: 1,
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
      rationale: "test",
      evidence: [],
      createdAt: "2026-12-18T12:00:00.000Z",
      expiresAt: "2027-12-18T12:00:00.000Z",
      scopeKey: SCOPE,
    });
    const watermark = advanceGovernanceWatermark(dir as string, SCOPE);

    const entriesBefore = loadGovernanceChain(dir as string, SCOPE);
    expect(detectChainRollback(entriesBefore, watermark)).toBe(false);

    const first = entriesBefore[0];
    if (!first || first.kind !== "approval") throw new Error("expected approval");
    const approvalPath = approvalRecordPath(dir as string, SCOPE, first.record.id);
    rmSync(approvalPath);

    const entriesAfter = loadGovernanceChain(dir as string, SCOPE);
    expect(detectChainRollback(entriesAfter, watermark)).toBe(true);
    expect(evaluateGovernanceTrust(dir as string, SCOPE).level).toBe("rollback");
  });

  it("marks trust unverified when approvals exist without watermark", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-wm-"));
    appendApprovalRecord(dir as string, {
      schemaVersion: 1,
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
      rationale: "test",
      evidence: [],
      createdAt: "2026-12-18T12:00:00.000Z",
      expiresAt: "2027-12-18T12:00:00.000Z",
      scopeKey: SCOPE,
    });
    expect(evaluateGovernanceTrust(dir as string, SCOPE).level).toBe("unverified");
    advanceGovernanceWatermark(dir as string, SCOPE);
    expect(evaluateGovernanceTrust(dir as string, SCOPE).level).toBe("local-verified");
    expect(readGovernanceWatermark(dir as string, SCOPE)?.chainPosition).toBe(0);
  });

  it("detects tampering at watermark position", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-wm-"));
    const record = appendApprovalRecord(dir as string, {
      schemaVersion: 1,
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
      rationale: "test",
      evidence: [],
      createdAt: "2026-12-18T12:00:00.000Z",
      expiresAt: "2027-12-18T12:00:00.000Z",
      scopeKey: SCOPE,
    });
    const watermark = advanceGovernanceWatermark(dir as string, SCOPE);
    const tampered = { ...record, rationale: "mutated", hash: "c".repeat(64) };
    writeFileSync(
      approvalRecordPath(dir as string, SCOPE, record.id),
      `${JSON.stringify(tampered, null, 2)}\n`,
    );
    expect(evaluateGovernanceTrust(dir as string, SCOPE).level).toBe("unverified");
    const loaded = loadGovernanceChain(dir as string, SCOPE);
    expect(detectChainRollback(loaded, watermark)).toBe(true);
  });
});

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ApprovalBrokerInput } from "../../src/governance/broker.js";
import {
  CliApprovalBroker,
  computeProofSignaturePayload,
  consumeNonce,
} from "../../src/governance/broker.js";
import { migrate } from "../../src/memory/local/db.js";

function makeInput(overrides?: Partial<ApprovalBrokerInput>): ApprovalBrokerInput {
  return {
    approvalId: "ap_00000000000000000000000001",
    manifestDigest: "a".repeat(64),
    approvalEpoch: 1,
    decision: "approved",
    risk: "R2",
    requiredApproverRole: "owner",
    policyVersion: "1",
    nonce: "test-nonce-001",
    expiresAt: "2027-12-31T23:59:59Z",
    principalId: "pr_local_abc123def456",
    ...overrides,
  };
}

describe("consumeNonce", () => {
  it("records a fresh nonce and returns true", () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    expect(consumeNonce(db, "nonce-a", "hap_00000000000000000000000001")).toBe(true);
  });

  it("rejects a duplicate nonce and returns false", () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    consumeNonce(db, "nonce-b", "hap_00000000000000000000000002");
    expect(consumeNonce(db, "nonce-b", "hap_00000000000000000000000003")).toBe(false);
  });
});

describe("computeProofSignaturePayload", () => {
  it("joins all fields with newline in canonical order", () => {
    const payload = computeProofSignaturePayload({
      approvalId: "ap_00000000000000000000000001",
      manifestDigest: "a".repeat(64),
      approvalEpoch: 1,
      decision: "approved",
      risk: "R2",
      requiredApproverRole: "owner",
      policyVersion: "1",
      nonce: "n1",
      expiresAt: "2027-12-31T23:59:59Z",
      principalId: "pr_local_abc",
    });
    const lines = payload.split("\n");
    expect(lines).toHaveLength(10);
    expect(lines[0]).toBe("ap_00000000000000000000000001");
    expect(lines[2]).toBe("1"); // approvalEpoch as string
    expect(lines[9]).toBe("pr_local_abc");
  });
});

describe("CliApprovalBroker", () => {
  it("generates a valid proof when human confirms", async () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    const fixedNow = new Date("2027-06-15T12:00:00Z");
    const broker = new CliApprovalBroker("broker-test", {
      sign: (payload) => `sig:${payload.length}`,
      confirmHumanPresence: async () => true,
      now: () => fixedNow,
    });
    const input = makeInput();
    const proof = await broker.requestApproval(input, db);

    expect(proof.schemaVersion).toBe(1);
    expect(proof.id).toMatch(/^hap_/);
    expect(proof.approvalId).toBe(input.approvalId);
    expect(proof.manifestDigest).toBe(input.manifestDigest);
    expect(proof.decision).toBe("approved");
    expect(proof.risk).toBe("R2");
    expect(proof.nonce).toBe(input.nonce);
    expect(proof.brokerId).toBe("broker-test");
    expect(proof.signature).toBe(`sig:${computeProofSignaturePayload(input).length}`);
    expect(proof.issuedAt).toBe("2027-06-15T12:00:00.000Z");
  });

  it("throws when human rejects confirmation", async () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    const broker = new CliApprovalBroker("broker-test", {
      sign: () => "sig",
      confirmHumanPresence: async () => false,
    });
    await expect(broker.requestApproval(makeInput(), db)).rejects.toThrow(/human approval denied/);
  });

  it("throws on nonce replay", async () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    const broker = new CliApprovalBroker("broker-test", {
      sign: () => "sig",
      confirmHumanPresence: async () => true,
    });
    const input = makeInput({ nonce: "replay-nonce" });
    await broker.requestApproval(input, db);
    await expect(broker.requestApproval(input, db)).rejects.toThrow(/nonce already consumed/);
  });
});

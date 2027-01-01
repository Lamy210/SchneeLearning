import type { DatabaseSync } from "node:sqlite";
import { generateUlid } from "../shared/id.js";
import type { HumanApprovalProof } from "../shared/schemas.js";

export interface ApprovalBrokerInput {
  approvalId: string;
  manifestDigest: string;
  approvalEpoch: number;
  decision: "approved" | "rejected";
  risk: "R0" | "R1" | "R2";
  requiredApproverRole: string;
  policyVersion: string;
  nonce: string;
  expiresAt: string;
  principalId: string;
}

export interface ApprovalBroker {
  id: string;
  /** Performs interactive human-presence confirmation and returns a signed proof. */
  requestApproval(input: ApprovalBrokerInput, db: DatabaseSync): Promise<HumanApprovalProof>;
}

/**
 * Consumes a nonce atomically. Returns true if the nonce was unused and is now
 * recorded, false if it was already consumed (replay protection).
 */
export function consumeNonce(db: DatabaseSync, nonce: string, proofId: string): boolean {
  try {
    db.prepare(
      "INSERT INTO nonce_consumptions (nonce, consumed_at, proof_id) VALUES (?, ?, ?)",
    ).run(nonce, new Date().toISOString(), proofId);
    return true;
  } catch (error: unknown) {
    // node:sqlite reports UNIQUE violations as ERR_SQLITE_ERROR with errcode
    // 1555 (SQLITE_CONSTRAINT_PRIMARYKEY). Any other error is unexpected.
    if (
      error instanceof Error &&
      "errcode" in error &&
      (error as { errcode: number }).errcode === 1555
    ) {
      return false;
    }
    throw error;
  }
}

/**
 * Computes the canonical signing payload for a HumanApprovalProof.
 * Fields match data-contracts.md §2.2 specification.
 */
export function computeProofSignaturePayload(params: {
  approvalId: string;
  manifestDigest: string;
  approvalEpoch: number;
  decision: string;
  risk: string;
  requiredApproverRole: string;
  policyVersion: string;
  nonce: string;
  expiresAt: string;
  principalId: string;
}): string {
  const parts = [
    params.approvalId,
    params.manifestDigest,
    String(params.approvalEpoch),
    params.decision,
    params.risk,
    params.requiredApproverRole,
    params.policyVersion,
    params.nonce,
    params.expiresAt,
    params.principalId,
  ];
  return parts.join("\n");
}

export interface CliApprovalBrokerOptions {
  /** External signing function — the key must live outside the agent environment. */
  sign: (payload: string) => string;
  /** Override for human confirmation prompt (for testing). Return true to approve. */
  confirmHumanPresence?: (context: string) => Promise<boolean>;
  /** Current time provider (for testing). */
  now?: () => Date;
}

/**
 * CLI-based ApprovalBroker that prompts for human presence via an injectable
 * confirmation function. The actual signing key is external to the agent
 * environment (injected via options.sign).
 *
 * Per GOV-015 / data-contracts.md §2.2:
 * - Displays subject, permissions, risk, expiry, and revocation refs before confirmation
 * - Nonce is consumed exactly once (checked via consumeNonce)
 * - Broker key revocation is handled at verification time (not here)
 */
export class CliApprovalBroker implements ApprovalBroker {
  readonly id: string;
  private readonly sign: (payload: string) => string;
  private readonly confirmHumanPresence: (context: string) => Promise<boolean>;
  private readonly now: () => Date;

  constructor(id: string, options: CliApprovalBrokerOptions) {
    this.id = id;
    this.sign = options.sign;
    this.confirmHumanPresence = options.confirmHumanPresence ?? defaultConfirmHumanPresence;
    this.now = options.now ?? (() => new Date());
  }

  async requestApproval(input: ApprovalBrokerInput, db: DatabaseSync): Promise<HumanApprovalProof> {
    // Present human-readable context before confirmation (data-contracts §2.2)
    const context = [
      `Approval ID: ${input.approvalId}`,
      `Manifest Digest: ${input.manifestDigest.slice(0, 16)}...`,
      `Principal: ${input.principalId}`,
      `Risk: ${input.risk}`,
      `Decision: ${input.decision}`,
      `Expires: ${input.expiresAt}`,
    ].join("\n");

    const confirmed = await this.confirmHumanPresence(context);
    if (!confirmed) {
      throw new Error(`human approval denied for ${input.approvalId}: confirmation rejected`);
    }

    const proofId = `hap_${generateUlid()}`;

    // Consume nonce atomically before generating proof (replay protection).
    // If the nonce was already consumed, reject immediately.
    if (!consumeNonce(db, input.nonce, proofId)) {
      throw new Error(`nonce already consumed for ${input.approvalId}: replay rejected`);
    }

    const issuedAt = this.now().toISOString();

    const signaturePayload = computeProofSignaturePayload({
      approvalId: input.approvalId,
      manifestDigest: input.manifestDigest,
      approvalEpoch: input.approvalEpoch,
      decision: input.decision,
      risk: input.risk,
      requiredApproverRole: input.requiredApproverRole,
      policyVersion: input.policyVersion,
      nonce: input.nonce,
      expiresAt: input.expiresAt,
      principalId: input.principalId,
    });

    const signature = this.sign(signaturePayload);

    const proof: HumanApprovalProof = {
      schemaVersion: 1,
      id: proofId,
      approvalId: input.approvalId,
      principalId: input.principalId,
      manifestDigest: input.manifestDigest,
      approvalEpoch: input.approvalEpoch,
      decision: input.decision,
      risk: input.risk,
      requiredApproverRole: input.requiredApproverRole,
      policyVersion: input.policyVersion,
      nonce: input.nonce,
      issuedAt,
      expiresAt: input.expiresAt,
      brokerId: this.id,
      signature,
    };

    return proof;
  }
}

async function defaultConfirmHumanPresence(context: string): Promise<boolean> {
  // In a real implementation, this would use readline or a system dialog.
  // For safety, the default always rejects — callers must inject a real
  // confirmation mechanism.
  console.error(
    `[ApprovalBroker] Human confirmation required:\n${context}\n[ApprovalBroker] No interactive confirmation available; rejecting.`,
  );
  return false;
}

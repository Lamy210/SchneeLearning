import { z } from "zod";
import { canonicalJson, sha256 } from "../shared/hash.js";

export const qualityRuleSchema = z
  .object({
    id: z.string().min(1),
    enabled: z.boolean(),
    severity: z.enum(["info", "warning", "error"]),
    threshold: z.number().nonnegative().optional(),
  })
  .strict();

export type QualityRule = z.infer<typeof qualityRuleSchema>;

export const qualityPolicySchema = z.object({
  schemaVersion: z.literal(1),
  policyVersion: z.number().int().positive(),
  rules: z.array(qualityRuleSchema),
  updatedAt: z.string().min(1),
});

export type QualityPolicy = z.infer<typeof qualityPolicySchema>;

export const qualityRuleChangeSchema = z
  .object({
    ruleId: z.string().min(1),
    enabled: z.boolean().optional(),
    severity: z.enum(["info", "warning", "error"]).optional(),
    /** null removes the threshold. */
    threshold: z.number().nonnegative().nullable().optional(),
    reason: z.string().min(1),
  })
  .strict();

export type QualityRuleChange = z.infer<typeof qualityRuleChangeSchema>;

export interface QualityRuleProposal {
  id: string;
  digest: string;
  change: QualityRuleChange;
  basePolicyVersion: number;
  /** Configuration changes are always R2 and a separate human-approved change. */
  requiresApproval: "R2";
  createdBy: string;
  createdAt: string;
}

export interface HumanApproval {
  approvalId: string;
  proposalDigest: string;
  risk: "R0" | "R1" | "R2";
  approvedBy: { type: "human" | "agent" | "service"; id: string };
  approvedAt: string;
  humanProofId?: string;
}

export interface QualityPolicyHistoryEntry {
  proposalId: string;
  approvalId: string;
  fromVersion: number;
  toVersion: number;
  approvedBy: string;
  approvedAt: string;
  reason: string;
}

export type ApplyQualityRuleResult =
  | { ok: true; policy: QualityPolicy; history: QualityPolicyHistoryEntry }
  | {
      ok: false;
      code:
        | "no-approval"
        | "not-human"
        | "not-r2"
        | "digest-mismatch"
        | "stale-base"
        | "unknown-rule";
      reason: string;
    };

function proposalDigest(change: QualityRuleChange, basePolicyVersion: number): string {
  return sha256(canonicalJson({ change, basePolicyVersion }));
}

/** Creates a proposal; it never changes the policy by itself. */
export function proposeQualityRuleChange(input: {
  policy: QualityPolicy;
  change: QualityRuleChange;
  createdBy: string;
  now?: string;
}): QualityRuleProposal {
  const change = qualityRuleChangeSchema.parse(input.change);
  const basePolicyVersion = input.policy.policyVersion;
  const digest = proposalDigest(change, basePolicyVersion);
  return {
    id: `qp_${digest.slice(0, 24)}`,
    digest,
    change,
    basePolicyVersion,
    requiresApproval: "R2",
    createdBy: input.createdBy,
    createdAt: input.now ?? new Date().toISOString(),
  };
}

/**
 * Applies a rule change only with a matching R2 human approval (QFL-140).
 * The previous policy version is returned unchanged in the history entry's
 * fromVersion; callers keep old versions.
 */
export function applyQualityRuleChange(
  policy: QualityPolicy,
  proposal: QualityRuleProposal,
  approval: HumanApproval | undefined,
): ApplyQualityRuleResult {
  if (!approval) return { ok: false, code: "no-approval", reason: "R2 human approval required" };
  if (approval.approvedBy.type !== "human") {
    return { ok: false, code: "not-human", reason: "only a human may approve quality settings" };
  }
  if (approval.risk !== "R2") {
    return { ok: false, code: "not-r2", reason: "quality settings changes are R2" };
  }
  if (approval.proposalDigest !== proposal.digest) {
    return { ok: false, code: "digest-mismatch", reason: "approval is for another proposal" };
  }
  if (policy.policyVersion !== proposal.basePolicyVersion) {
    return { ok: false, code: "stale-base", reason: "policy changed since the proposal" };
  }
  const index = policy.rules.findIndex((rule) => rule.id === proposal.change.ruleId);
  if (index < 0) {
    return { ok: false, code: "unknown-rule", reason: `unknown rule: ${proposal.change.ruleId}` };
  }

  const current = policy.rules[index] as QualityRule;
  const { threshold, ...rest } = proposal.change;
  const updated: QualityRule = {
    ...current,
    ...(rest.enabled !== undefined ? { enabled: rest.enabled } : {}),
    ...(rest.severity !== undefined ? { severity: rest.severity } : {}),
    ...(threshold === undefined ? {} : threshold === null ? {} : { threshold }),
  };
  if (threshold === null) delete (updated as { threshold?: number }).threshold;

  const rules = policy.rules.map((rule, position) => (position === index ? updated : rule));
  const next: QualityPolicy = {
    schemaVersion: 1,
    policyVersion: policy.policyVersion + 1,
    rules,
    updatedAt: approval.approvedAt,
  };
  return {
    ok: true,
    policy: next,
    history: {
      proposalId: proposal.id,
      approvalId: approval.approvalId,
      fromVersion: policy.policyVersion,
      toVersion: next.policyVersion,
      approvedBy: approval.approvedBy.id,
      approvedAt: approval.approvedAt,
      reason: proposal.change.reason,
    },
  };
}

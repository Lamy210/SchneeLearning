import { z } from "zod";
import { scopeRefSchema } from "./config.js";

const ulid = "[0-9A-HJKMNP-TV-Z]{26}";
const prefixedId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_${ulid}$`));

export const knowledgeKindSchema = z.enum([
  "fact",
  "lesson",
  "preference",
  "decision",
  "procedure",
  "skill",
  "negative_knowledge",
  "constraint",
  "hypothesis",
  "regression_test_candidate",
  "quality_rule_candidate",
]);

export const knowledgeStatusSchema = z.enum([
  "proposed",
  "active",
  "quarantined",
  "superseded",
  "deprecated",
  "revoked",
  "expired",
]);

export const riskSchema = z.enum(["R0", "R1", "R2"]);
export const classificationSchema = z.enum(["D0", "D1", "D2"]);
export const trustSchema = z.enum(["T0", "T1", "T2", "T3"]);

export const redactionReportSchema = z.object({
  applied: z.boolean(),
  detectors: z.array(z.string()),
  fields: z.array(z.string()),
  classification: classificationSchema,
});

export const textRecordSchema = z.object({
  original: z.string(),
  normalized: z.string(),
  language: z.enum(["ja", "en", "mixed", "unknown"]),
  spans: z
    .array(
      z.object({
        start: z.number().int().nonnegative(),
        end: z.number().int().nonnegative(),
        lang: z.enum(["ja", "en", "other"]),
      }),
    )
    .default([]),
  segments: z.array(z.string()).default([]),
  translations: z
    .array(
      z.object({
        lang: z.enum(["ja", "en"]),
        text: z.string(),
        provenance: z.enum(["human", "dictionary", "llm"]),
        confidence: z.number().min(0).max(1),
        createdAt: z.iso.datetime(),
      }),
    )
    .default([]),
  aliases: z.array(z.string()).default([]),
  termRefs: z.array(z.string()).default([]),
});

export const evidenceRefSchema = z.object({
  sourceGroup: z.string().optional(),
  type: z.enum([
    "event",
    "commit",
    "file",
    "test",
    "diagnostic",
    "review",
    "url",
    "session",
    "skill",
  ]),
  id: z.string(),
  locator: z.string().optional(),
  digest: z.string().optional(),
  note: z.string().optional(),
});

export const generatedBySchema = z.object({
  principalId: z.string().min(1),
  sessionId: z.string().optional(),
  clientId: z.string().optional(),
});

export const principalSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  type: z.enum(["human", "agent", "service"]),
  displayName: z.string().optional(),
  orgIds: z.array(z.string()),
  roles: z.array(z.string()),
  sessionId: z.string().optional(),
  delegatedFrom: z.string().optional(),
  authorizedScopes: z.array(z.lazy(() => scopeGrantSchema)),
  expiresAt: z.iso.datetime().optional(),
});

export const scopeGrantSchema: z.ZodType<unknown> = z.object({
  schemaVersion: z.literal(1),
  id: prefixedId("sg"),
  granteePrincipalId: z.string().min(1),
  scope: scopeRefSchema,
  actions: z.array(z.enum(["read", "write", "approve", "share"])),
  version: z.number().int().positive(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  approvalEpoch: z.number().int().nonnegative(),
  grantedBy: z.string().min(1),
  grantedAt: z.iso.datetime(),
  parentGrantId: prefixedId("sg").optional(),
  inheritedActions: z.array(z.enum(["read", "write", "approve", "share"])).optional(),
  expiresAt: z.iso.datetime().optional(),
  revokedAt: z.iso.datetime().optional(),
});

export const knowledgeRecordSchema = z.object({
  schemaVersion: z.literal(1),
  id: prefixedId("kn"),
  kind: knowledgeKindSchema,
  scope: scopeRefSchema,
  generatedBy: generatedBySchema,
  title: z.string().min(1),
  statement: z.string().min(1),
  rationale: z.string().optional(),
  applicability: z
    .object({
      appliesWhen: z.array(z.string()).default([]),
      notAppliesWhen: z.array(z.string()).default([]),
      languages: z.array(z.string()).optional(),
      paths: z.array(z.string()).optional(),
    })
    .optional(),
  confidence: z.number().min(0).max(1),
  risk: riskSchema,
  status: knowledgeStatusSchema,
  approvalEpoch: z.number().int().nonnegative(),
  version: z.number().int().positive(),
  supersedes: z.array(prefixedId("kn")).default([]),
  supersededBy: prefixedId("kn").optional(),
  related: z.array(prefixedId("kn")).default([]),
  contradicts: z.array(prefixedId("kn")).default([]),
  evidence: z.array(evidenceRefSchema).min(1),
  durability: z.enum(["ephemeral", "persistent"]),
  sourceEvents: z.array(prefixedId("ev")).default([]),
  text: textRecordSchema,
  tags: z.array(z.string()).default([]),
  approvalRef: prefixedId("ap").optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  reviewAfter: z.iso.datetime().optional(),
  expiresAt: z.iso.datetime().optional(),
  classification: classificationSchema,
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  extensions: z.record(z.string(), z.unknown()).optional(),
});

export const candidateDispositionSchema = z.enum([
  "new",
  "created",
  "updated",
  "merged",
  "held",
  "rejected",
  "related",
]);

export const causeAnalysisSchema = z.object({
  facts: z.array(evidenceRefSchema).default([]),
  inferences: z
    .array(
      z.object({
        text: z.string(),
        basis: z.array(z.string()),
        confidence: z.number().min(0).max(1),
      }),
    )
    .default([]),
  hypotheses: z.array(z.object({ text: z.string(), testPlan: z.string().optional() })).default([]),
});

export const learningCandidateSchema = z.object({
  schemaVersion: z.literal(1),
  id: prefixedId("cd"),
  episodeId: prefixedId("ep"),
  proposedKind: z.union([knowledgeKindSchema, z.literal("skill")]),
  scope: scopeRefSchema,
  generatedBy: generatedBySchema,
  title: z.string().min(1),
  statement: z.string().min(1),
  evidence: z.array(evidenceRefSchema).min(1),
  facts: z.array(z.string()).default([]),
  inferences: causeAnalysisSchema.shape.inferences,
  hypotheses: causeAnalysisSchema.shape.hypotheses,
  generalizationBasis: z.string().optional(),
  risk: riskSchema,
  riskReasons: z.array(z.string()).default([]),
  disposition: candidateDispositionSchema,
  dispositionReason: z.string().optional(),
  relatedKnowledge: z.array(prefixedId("kn")).default([]),
  mergedFrom: z.array(prefixedId("cd")).default([]),
  contradictions: z.array(prefixedId("kn")).default([]),
  skillRequired: z.boolean(),
  pipelineVersion: z.string().min(1),
  modelUsage: z
    .object({
      generatorModel: z.string().optional(),
      reviewerModel: z.string().optional(),
      provider: z.string().optional(),
      inputTokens: z.number().int().nonnegative().optional(),
      outputTokens: z.number().int().nonnegative().optional(),
      costUsd: z.number().nonnegative().optional(),
      latencyMs: z.number().int().nonnegative().optional(),
    })
    .optional(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});

export const approvalRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: prefixedId("ap"),
    subject: z.object({
      type: z.enum(["knowledge", "skill", "policy", "scope-grant"]),
      id: z.string().min(1),
      version: z.number().int().positive(),
      contentHash: z.string().regex(/^[a-f0-9]{64}$/),
      manifestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    approvalEpoch: z.number().int().nonnegative(),
    decision: z.enum(["approved", "rejected"]),
    risk: riskSchema,
    approver: z.object({
      type: z.enum(["human", "agent", "policy"]),
      id: z.string().min(1),
      principalId: z.string().min(1),
      role: z.string().min(1),
      requestedRole: z.string().min(1),
    }),
    rationale: z.string().min(1),
    evidence: z.array(z.string()).default([]),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    chainPosition: z.number().int().nonnegative(),
    scopeKey: z.string().min(1),
    modelUsage: z.record(z.string(), z.unknown()).optional(),
    prevHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    signature: z.string().optional(),
    humanProofRef: prefixedId("hap").optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.risk !== "R2") return;
    if (!value.humanProofRef) {
      ctx.addIssue({
        code: "custom",
        message: "R2 requires humanProofRef",
        path: ["humanProofRef"],
      });
    }
    if (value.approver.type !== "human") {
      ctx.addIssue({
        code: "custom",
        message: "R2 approver must be human",
        path: ["approver", "type"],
      });
    }
  });

export const revocationRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: prefixedId("rv"),
    subject: z.object({
      type: z.enum(["knowledge", "skill", "policy", "scope-grant"]),
      id: z.string().min(1),
      version: z.number().int().positive().optional(),
      contentHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    }),
    reasonCode: z.enum([
      "incorrect",
      "obsolete",
      "security",
      "user-request",
      "policy",
      "superseded",
    ]),
    reason: z.string().min(1),
    revokedBy: z.object({
      type: z.enum(["human", "agent", "policy"]),
      id: z.string().min(1),
      principalId: z.string().min(1),
    }),
    createdAt: z.iso.datetime(),
    chainPosition: z.number().int().nonnegative(),
    scopeKey: z.string().min(1),
    prevHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    signature: z.string().optional(),
  })
  .strict();

export const governanceWatermarkSchema = z
  .object({
    schemaVersion: z.literal(1),
    scopeKey: z.string().min(1),
    chainHeadHash: z.string().regex(/^[a-f0-9]{64}$/),
    // -1 represents an empty governance chain at init (GOV-010).
    chainPosition: z.number().int().min(-1),
    verifiedAt: z.iso.datetime(),
    subjectHeads: z
      .record(
        z.string(),
        z.object({
          approvalId: prefixedId("ap").optional(),
          revocationId: prefixedId("rv").optional(),
          epoch: z.number().int().nonnegative().optional(),
        }),
      )
      .default({}),
    source: z.enum(["local", "remote-anchor"]),
    trust: z.enum(["anchored", "local-verified", "unverified"]),
    anchor: z
      .object({
        ref: z.string().min(1),
        pushedAt: z.iso.datetime().optional(),
      })
      .optional(),
  })
  .strict();

export type GovernanceWatermark = z.infer<typeof governanceWatermarkSchema>;
export type RevocationRecord = z.infer<typeof revocationRecordSchema>;
export type KnowledgeRecord = z.infer<typeof knowledgeRecordSchema>;
export type LearningCandidate = z.infer<typeof learningCandidateSchema>;
export type ApprovalRecord = z.infer<typeof approvalRecordSchema>;
export type KnowledgeKind = z.infer<typeof knowledgeKindSchema>;
export type KnowledgeStatus = z.infer<typeof knowledgeStatusSchema>;
export type RedactionReport = z.infer<typeof redactionReportSchema>;
export type ScopeGrant = {
  schemaVersion: 1;
  id: string;
  granteePrincipalId: string;
  scope: z.infer<typeof scopeRefSchema>;
  actions: ("read" | "write" | "approve" | "share")[];
  version: number;
  contentHash: string;
  approvalEpoch: number;
  grantedBy: string;
  grantedAt: string;
  parentGrantId?: string;
  inheritedActions?: ("read" | "write" | "approve" | "share")[];
  expiresAt?: string;
  revokedAt?: string;
};

export const humanApprovalProofSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: prefixedId("hap"),
    approvalId: prefixedId("ap"),
    principalId: z.string().min(1),
    manifestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    approvalEpoch: z.number().int().nonnegative(),
    decision: z.enum(["approved", "rejected"]),
    risk: riskSchema,
    requiredApproverRole: z.string().min(1),
    policyVersion: z.string().min(1),
    nonce: z.string().min(1),
    issuedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    brokerId: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();

export type HumanApprovalProof = z.infer<typeof humanApprovalProofSchema>;

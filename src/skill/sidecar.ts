import { z } from "zod";
import type { SkillHistoryEntry, SkillVersionRecord } from "./record.js";

/** SchneeLearning metadata file next to SKILL.md (SKL-001, ADR-0011). */
export const SKILL_SIDECAR_FILE = "schnee.skill.json";

export const skillStatusSchema = z.enum([
  "captured",
  "candidate",
  "validating",
  "pending_review",
  "pending_approval",
  "active",
  "quarantined",
  "superseded",
  "deprecated",
  "revoked",
  "rejected",
  "archived",
]);

export const skillHistoryEntrySchema = z.strictObject({
  at: z.string(),
  from: skillStatusSchema.optional(),
  to: skillStatusSchema,
  version: z.number().int().positive(),
  contentHash: z.string().min(1),
  actor: z.strictObject({
    type: z.enum(["system", "agent", "human", "security", "policy"]),
    id: z.string().min(1),
  }),
  reason: z.string(),
});

/** Mirrors SkillVersionRecord (docs/specifications/data-contracts.md §8). */
export const skillVersionRecordSchema = z.strictObject({
  id: z.string().min(1),
  lineageId: z.string().min(1),
  name: z.string().min(1),
  version: z.number().int().positive(),
  status: skillStatusSchema,
  statusVersion: z.number().int().positive(),
  approvalEpoch: z.number().int().nonnegative(),
  contentHash: z.string().min(1),
  manifestDigest: z.string().min(1),
  classification: z.enum(["D0", "D1", "D2"]),
  risk: z.enum(["R0", "R1", "R2"]),
  capabilities: z.array(z.string()),
  scopeKey: z.string().min(1),
  appliesWhen: z.array(z.string()),
  notAppliesWhen: z.array(z.string()),
  requires: z.array(z.string()),
  conflictsWith: z.array(z.string()),
  generatedByPrincipalId: z.string().min(1),
  lastReviewerId: z.string().optional(),
  history: z.array(skillHistoryEntrySchema),
});

export const skillSidecarSchema = z.strictObject({
  schemaVersion: z.literal(1),
  record: skillVersionRecordSchema,
});

export type SkillSidecar = z.infer<typeof skillSidecarSchema>;

/**
 * Exact optional properties: the interface declares `from?`/`lastReviewerId?`
 * without `| undefined`, so undefined values are dropped instead of set.
 */
function toRecord(parsed: z.infer<typeof skillVersionRecordSchema>): SkillVersionRecord {
  const { lastReviewerId, history, ...rest } = parsed;
  return {
    ...rest,
    ...(lastReviewerId === undefined ? {} : { lastReviewerId }),
    history: history.map((entry): SkillHistoryEntry => {
      const { from, ...other } = entry;
      return { ...other, ...(from === undefined ? {} : { from }) };
    }),
  };
}

/** Validates and returns the record stored in a sidecar file. */
export function parseSkillSidecar(content: string): SkillVersionRecord {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch (error) {
    throw new Error(
      `invalid ${SKILL_SIDECAR_FILE}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = skillSidecarSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`invalid ${SKILL_SIDECAR_FILE}: ${detail}`);
  }
  return toRecord(parsed.data.record);
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, sortValue(entry)]),
    );
  }
  return value;
}

/** Serializes a record into the sidecar format (sorted keys: stable output). */
export function serializeSkillSidecar(record: SkillVersionRecord): string {
  return `${JSON.stringify(sortValue({ schemaVersion: 1, record }), null, 2)}\n`;
}

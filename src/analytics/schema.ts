import { z } from "zod";

/** Inclusive from, exclusive to (AN-001). */
export const periodSchema = z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).strict();

export const skillMetricsSchema = z
  .object({
    skillId: z.string().min(1),
    uses: z.number().int().nonnegative(),
    successes: z.number().int().nonnegative(),
    successRate: z.number().min(0).max(1),
  })
  .strict();

const counts = z.record(z.string(), z.number().int().nonnegative());

/** Aggregate metrics only: counts and metadata, never raw content (AN-003). */
export const analyticsMetricsSchema = z
  .object({
    period: periodSchema,
    scopeKey: z.string().min(1),
    events: z.object({ total: z.number().int().nonnegative(), byType: counts }).strict(),
    jobs: z.object({ total: z.number().int().nonnegative(), byState: counts }).strict(),
    documents: z
      .object({
        total: z.number().int().nonnegative(),
        byKind: counts,
        byStatus: counts,
      })
      .strict(),
    candidates: z
      .object({
        total: z.number().int().nonnegative(),
        byStatus: counts,
        byRisk: counts,
      })
      .strict(),
    search: z
      .object({
        runs: z.number().int().nonnegative(),
        hitRuns: z.number().int().nonnegative(),
        emptyRuns: z.number().int().nonnegative(),
        hitRate: z.number().min(0).max(1),
        tokens: z.number().int().nonnegative(),
        costUsd: z.number().nonnegative(),
      })
      .strict(),
    recurrence: z.object({ total: z.number().int().nonnegative(), byFingerprint: counts }).strict(),
    mislearned: z.number().int().nonnegative(),
    skills: z.array(skillMetricsSchema),
  })
  .strict();

/** The exported JSON document (AN-005): period, scope, metrics and environment. */
export const analyticsReportSchema = z
  .object({
    schemaVersion: z.literal(1),
    generatedAt: z.iso.datetime(),
    period: periodSchema,
    scopeKey: z.string().min(1),
    environment: z.record(z.string(), z.string()).optional(),
    metrics: analyticsMetricsSchema,
  })
  .strict();

export type Period = z.infer<typeof periodSchema>;
export type SkillMetrics = z.infer<typeof skillMetricsSchema>;
export type AnalyticsMetrics = z.infer<typeof analyticsMetricsSchema>;
export type AnalyticsReportPayload = z.infer<typeof analyticsReportSchema>;

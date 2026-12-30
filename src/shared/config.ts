import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const scopeRefSchema = z.discriminatedUnion("level", [
  z.object({
    level: z.literal("session"),
    sessionId: z.string().min(1),
    expiresAt: z.iso.datetime(),
  }),
  z.object({ level: z.literal("personal"), ownerId: z.string().min(1) }),
  z.object({ level: z.literal("organization"), orgId: z.string().min(1) }),
  z.object({
    level: z.literal("repository"),
    orgId: z.string().min(1),
    repoId: z.string().min(1),
  }),
  z.object({
    level: z.literal("component"),
    orgId: z.string().min(1),
    repoId: z.string().min(1),
    component: z.string().min(1),
  }),
]);

export type ScopeRef = z.infer<typeof scopeRefSchema>;

const weightsSchema = z
  .object({
    bm25: z.number().nonnegative().default(1.0),
    trigram: z.number().nonnegative().default(0.8),
    feature: z.number().nonnegative().default(0.6),
    dictionary: z.number().nonnegative().default(0.6),
    instr: z.number().nonnegative().default(0.5),
    dense: z.number().nonnegative().default(1.0),
  })
  .prefault({});

export const configSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  organizationId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  privacy: z
    .object({
      classification: z.enum(["D0", "D1", "D2"]).default("D1"),
      sendToExternalLlm: z.boolean().default(false),
    })
    .prefault({}),
  retrieval: z
    .object({
      limit: z.number().int().min(1).max(100).default(10),
      budgetTokens: z.number().int().positive().default(2000),
      weights: weightsSchema,
      /** BM25 column weights for doc_bm25 (id, title, body, tags). */
      bm25ColumnWeights: z.array(z.number().nonnegative()).length(4).default([1, 3, 1, 2]),
      embeddings: z
        .object({
          /** The dense arm is off unless explicitly enabled (DENSE-001). */
          enabled: z.boolean().default(false),
          model: z.string().min(1).default("Xenova/multilingual-e5-small"),
          /** Defaults to <cwd>/.schnee/local/models (DENSE-007). */
          cacheDir: z.string().min(1).optional(),
          offline: z.boolean().default(false),
          minSimilarity: z.number().min(-1).max(1).optional(),
          maxScanBytes: z
            .number()
            .int()
            .positive()
            .default(8 * 1024 * 1024),
        })
        .prefault({}),
    })
    .prefault({}),
  learning: z
    .object({
      llm: z.enum(["none", "external"]).default("none"),
      /** LEARN-014: max serialized event payload size in UTF-8 bytes. */
      maxEventPayloadBytes: z
        .number()
        .int()
        .positive()
        .default(1024 * 1024),
    })
    .prefault({}),
  retention: z
    .object({
      eventsDays: z.number().int().positive().default(90),
      rawSessionDays: z.number().int().positive().default(30),
    })
    .prefault({}),
});

export type SchneeConfig = z.infer<typeof configSchema>;

export function defaultConfig(): SchneeConfig {
  return configSchema.parse({});
}

export function parseConfig(input: unknown): SchneeConfig {
  return configSchema.parse(input);
}

/** Reads schnee.config.json from the working directory, or the defaults. */
export function loadConfig(cwd: string): SchneeConfig {
  const path = join(cwd, "schnee.config.json");
  if (!existsSync(path)) return defaultConfig();
  return parseConfig(JSON.parse(readFileSync(path, "utf8")));
}

/** Stable storage key for a resolved scope (used by the index and evaluators). */
export function scopeKeyOf(scope: ScopeRef): string {
  switch (scope.level) {
    case "organization":
      return scope.orgId;
    case "repository":
      return `${scope.orgId}__${scope.repoId}`;
    case "component":
      return `${scope.orgId}__${scope.repoId}__${scope.component}`;
    case "personal":
      return `personal__${scope.ownerId}`;
    case "session":
      return `session__${scope.sessionId}`;
  }
}

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  type AdaptiveConfig,
  type AdaptiveSettingsSnapshot,
  AdaptiveSettingsStore,
} from "./adaptive.js";
import { QUERY_CLASSES } from "./planner.js";

const classProfileSchema = z.object({
  weights: z.record(z.string(), z.number()).optional(),
  enabledArms: z.array(z.string()).optional(),
  maxCandidates: z.number().int().positive().optional(),
});

const adaptiveConfigSchema = z.object({
  schemaVersion: z.literal(1),
  version: z.number().int().nonnegative(),
  status: z.enum(["candidate", "active"]),
  activation: z.object({ decidedAt: z.string(), decision: z.string() }).optional(),
  profiles: z.record(z.string(), classProfileSchema),
});

const snapshotSchema = z.object({
  schemaVersion: z.literal(1),
  changes: z
    .array(
      z.object({
        config: adaptiveConfigSchema,
        reason: z.string(),
        at: z.string(),
      }),
    )
    .min(1),
});

/** Local state, never knowledge: adaptive settings live next to the database. */
export function adaptiveSettingsPath(cwd: string): string {
  return join(cwd, ".schnee", "local", "adaptive.json");
}

export function initialAdaptiveConfig(version = 1): AdaptiveConfig {
  return { schemaVersion: 1, version, status: "active", profiles: {} };
}

/** Parses and validates a persisted history, rejecting unknown query classes. */
export function parseAdaptiveSnapshot(raw: unknown): AdaptiveSettingsSnapshot {
  const parsed = snapshotSchema.parse(raw);
  for (const change of parsed.changes) {
    for (const klass of Object.keys(change.config.profiles)) {
      if (!(QUERY_CLASSES as readonly string[]).includes(klass)) {
        throw new Error(`unknown query class in adaptive settings: ${klass}`);
      }
    }
  }
  return parsed as AdaptiveSettingsSnapshot;
}

/** Loads the history; undefined when no adaptive settings have been written. */
export function loadAdaptiveSettings(cwd: string): AdaptiveSettingsStore | undefined {
  const path = adaptiveSettingsPath(cwd);
  if (!existsSync(path)) return undefined;
  const snapshot = parseAdaptiveSnapshot(JSON.parse(readFileSync(path, "utf8")));
  return AdaptiveSettingsStore.fromSnapshot(snapshot);
}

/** Creates the default store on first use. */
export function loadOrCreateAdaptiveSettings(cwd: string): AdaptiveSettingsStore {
  return loadAdaptiveSettings(cwd) ?? new AdaptiveSettingsStore(initialAdaptiveConfig());
}

export function saveAdaptiveSettings(cwd: string, store: AdaptiveSettingsStore): string {
  const path = adaptiveSettingsPath(cwd);
  mkdirSync(dirname(path), { recursive: true });
  const snapshot: AdaptiveSettingsSnapshot = store.snapshot();
  writeFileSync(path, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  return path;
}

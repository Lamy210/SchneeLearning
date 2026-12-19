import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AdaptiveComparison,
  adaptiveComparisonMarkdown,
  compareAdaptiveConfigs,
} from "../../eval/adaptive-comparison.js";
import { P0_MINI_CASES, P0_MINI_CORPUS } from "../../eval/p0-mini.js";
import {
  type ActivationDecision,
  type AdaptiveChange,
  type AdaptiveConfig,
  AdaptiveSettingsStore,
} from "../../retrieval/adaptive.js";
import {
  adaptiveSettingsPath,
  initialAdaptiveConfig,
  loadAdaptiveSettings,
  loadOrCreateAdaptiveSettings,
  parseClassProfile,
  saveAdaptiveSettings,
} from "../../retrieval/adaptive-settings.js";
import { QUERY_CLASSES } from "../../retrieval/planner.js";
import { loadConfig } from "../../shared/config.js";

export interface AdaptiveCommandOptions {
  cwd: string;
  /** Injectable clock for deterministic history entries. */
  now?: string;
}

function nowIso(options: AdaptiveCommandOptions): string {
  return options.now ?? new Date().toISOString();
}

/**
 * The gate judges the candidate's plan, so a candidate is evaluated as if it
 * were active (selectAdaptivePlan falls back to the fixed baseline otherwise).
 * This view is never persisted: the stored status stays "candidate" until the
 * gate passes and `store.activate` records it (ADAPT-003).
 */
function evaluationView(config: AdaptiveConfig): AdaptiveConfig {
  return config.status === "candidate" ? { ...config, status: "active" } : config;
}

function requireSettings(cwd: string) {
  const store = loadAdaptiveSettings(cwd);
  if (!store) {
    throw new Error(
      `no adaptive settings at ${adaptiveSettingsPath(cwd)} (run \`schnee adaptive propose\`)`,
    );
  }
  return store;
}

/** Prints the versioned history and returns it (ADAPT-002). */
export function runAdaptiveHistory(options: AdaptiveCommandOptions): readonly AdaptiveChange[] {
  const store = requireSettings(options.cwd);
  const current = store.current();
  const history = store.history();
  for (const entry of history) {
    const marker = entry.version === current.version && entry.status === current.status ? "*" : " ";
    console.log(
      `${marker} v${entry.version} ${entry.status.padEnd(9)} ${entry.at}  ${entry.reason}`,
    );
  }
  return history;
}

/** Prints the effective configuration and returns it. */
export function runAdaptiveStatus(options: AdaptiveCommandOptions): AdaptiveConfig {
  const store = requireSettings(options.cwd);
  const current = store.current();
  console.log(`version: ${current.version}`);
  console.log(`status: ${current.status}`);
  console.log(`profiles: ${Object.keys(current.profiles).sort().join(", ") || "(none)"}`);
  if (current.activation) {
    console.log(`activated: ${current.activation.decidedAt} — ${current.activation.decision}`);
  }
  return current;
}

/** Reads a profile map from JSON, rejecting unknown query classes. */
export function parseProfiles(raw: unknown): AdaptiveConfig["profiles"] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("profiles file must contain a JSON object of query class → profile");
  }
  const profiles: AdaptiveConfig["profiles"] = {};
  for (const [klass, profile] of Object.entries(raw)) {
    if (!(QUERY_CLASSES as readonly string[]).includes(klass)) {
      throw new Error(
        `unknown query class: ${klass} (expected one of ${QUERY_CLASSES.join(", ")})`,
      );
    }
    profiles[klass as (typeof QUERY_CLASSES)[number]] = parseClassProfile(profile);
  }
  return profiles;
}

/** Adds a candidate version; it never becomes active by itself (ADAPT-003). */
export function runAdaptivePropose(
  options: AdaptiveCommandOptions & { profilesFile: string; reason: string },
): AdaptiveConfig {
  const raw = JSON.parse(readFileSync(options.profilesFile, "utf8")) as unknown;
  const profiles = parseProfiles(raw);
  const store = loadOrCreateAdaptiveSettings(options.cwd);
  const config = store.propose(profiles, options.reason, nowIso(options));
  saveAdaptiveSettings(options.cwd, store);
  console.log(`proposed v${config.version} (candidate): ${options.reason}`);
  return config;
}

/**
 * Evaluates the current candidate on RecallBench dev and activates it only
 * when the gate passes (ADAPT-003). A rejection is printed and returned.
 */
export function runAdaptiveActivate(options: AdaptiveCommandOptions): {
  activated: boolean;
  decision: ActivationDecision;
  comparison: AdaptiveComparison;
} {
  const store = requireSettings(options.cwd);
  const current = store.current();
  if (current.status !== "candidate") {
    throw new Error(`adaptive v${current.version} is ${current.status}: nothing to activate`);
  }
  const comparison = compareAdaptiveConfigs({
    cases: P0_MINI_CASES,
    corpus: P0_MINI_CORPUS,
    config: evaluationView(current),
    weights: loadConfig(options.cwd).retrieval.weights,
  });
  const at = nowIso(options);
  const activated = store.activate(comparison.decision, at) !== undefined;
  if (activated) saveAdaptiveSettings(options.cwd, store);
  console.log(adaptiveComparisonMarkdown(comparison));
  if (!activated) {
    console.log(`not activated: ${comparison.decision.reason}`);
  }
  return { activated, decision: comparison.decision, comparison };
}

/** Restores an earlier version as a new one; the history is kept (ADAPT-002). */
export function runAdaptiveRollback(
  options: AdaptiveCommandOptions & { version: number; reason: string },
): AdaptiveConfig {
  const store = requireSettings(options.cwd);
  const config = store.rollback(options.version, options.reason, nowIso(options));
  if (!config) {
    const known = [...new Set(store.history().map((entry) => entry.version))].sort((a, b) => a - b);
    throw new Error(`unknown adaptive version: ${options.version} (known: ${known.join(", ")})`);
  }
  saveAdaptiveSettings(options.cwd, store);
  console.log(`rolled back to v${options.version} as v${config.version} (${config.status})`);
  return config;
}

/** Runs the fixed-vs-adaptive comparison without changing settings. */
export function runAdaptiveEvaluate(options: AdaptiveCommandOptions & { outDir?: string }): {
  comparison: AdaptiveComparison;
  markdown: string;
  reportPath?: string;
  markdownPath?: string;
} {
  const store = requireSettings(options.cwd);
  const comparison = compareAdaptiveConfigs({
    cases: P0_MINI_CASES,
    corpus: P0_MINI_CORPUS,
    config: evaluationView(store.current()),
    weights: loadConfig(options.cwd).retrieval.weights,
  });
  const markdown = adaptiveComparisonMarkdown(comparison);
  let reportPath: string | undefined;
  let markdownPath: string | undefined;
  if (options.outDir) {
    mkdirSync(options.outDir, { recursive: true });
    reportPath = join(options.outDir, "adaptive-comparison.json");
    markdownPath = join(options.outDir, "adaptive-comparison.md");
    writeFileSync(reportPath, `${JSON.stringify(comparison, null, 2)}\n`, "utf8");
    writeFileSync(markdownPath, markdown, "utf8");
  }
  console.log(markdown);
  return {
    comparison,
    markdown,
    ...(reportPath ? { reportPath } : {}),
    ...(markdownPath ? { markdownPath } : {}),
  };
}

/** Ensures an out-of-the-box history file exists; used by `adaptive init`. */
export function runAdaptiveInit(options: AdaptiveCommandOptions): AdaptiveConfig {
  const existing = loadAdaptiveSettings(options.cwd);
  if (existing) {
    console.log(`adaptive settings already exist at ${adaptiveSettingsPath(options.cwd)}`);
    return existing.current();
  }
  // The initial configuration is the evaluated fixed baseline: active, no profiles.
  const store = new AdaptiveSettingsStore(initialAdaptiveConfig(), nowIso(options));
  saveAdaptiveSettings(options.cwd, store);
  console.log(`adaptive settings created at ${adaptiveSettingsPath(options.cwd)}`);
  return store.current();
}

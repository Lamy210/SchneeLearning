import type { QueryClass } from "./planner.js";

export const DEFAULT_ALLOWED_ARMS = ["bm25", "trigram", "feature", "instr", "dictionary"] as const;

export interface AdaptiveBounds {
  minWeight: number;
  maxWeight: number;
  minCandidates: number;
  maxCandidates: number;
  allowedArms: readonly string[];
}

export const DEFAULT_BOUNDS: AdaptiveBounds = {
  minWeight: 0,
  maxWeight: 2,
  minCandidates: 8,
  maxCandidates: 100,
  allowedArms: DEFAULT_ALLOWED_ARMS,
};

export interface ClassProfile {
  weights?: Readonly<Record<string, number>>;
  enabledArms?: readonly string[];
  maxCandidates?: number;
}

export interface AdaptiveConfig {
  schemaVersion: 1;
  version: number;
  /** Only an evaluated config may become active (ADAPT-003). */
  status: "candidate" | "active";
  activation?: { decidedAt: string; decision: string };
  profiles: Partial<Record<QueryClass, ClassProfile>>;
}

export interface AdaptivePlan {
  klass: QueryClass;
  version: number;
  applied: boolean;
  weights: Readonly<Record<string, number>>;
  enabledArms: readonly string[];
  maxCandidates: number;
  reason: string;
  /** Human-readable records of every bounded adjustment (ADAPT-002). */
  clamped: string[];
}

function clamp(value: number, min: number, max: number): { value: number; clamped: boolean } {
  if (!Number.isFinite(value)) return { value: min, clamped: true };
  if (value < min) return { value: min, clamped: true };
  if (value > max) return { value: max, clamped: true };
  return { value, clamped: false };
}

export interface SelectAdaptiveOptions {
  bounds?: AdaptiveBounds;
  baselineWeights?: Readonly<Record<string, number>>;
  baselineMaxCandidates?: number;
}

/**
 * Chooses arms, weights and the candidate cap for a query class (ADAPT-001).
 * Every value is clamped into the configured bounds and each adjustment is
 * recorded (ADAPT-002). Unknown classes, inactive configs and errors fall back
 * to the evaluated fixed baseline (ADAPT-004), deterministically (ADAPT-005).
 */
export function selectAdaptivePlan(
  klass: QueryClass,
  config: AdaptiveConfig,
  options: SelectAdaptiveOptions = {},
): AdaptivePlan {
  const bounds = options.bounds ?? DEFAULT_BOUNDS;
  const baselineWeights = options.baselineWeights ?? {
    bm25: 1,
    trigram: 0.8,
    feature: 0.6,
    instr: 0.5,
  };
  const baselineCandidates = options.baselineMaxCandidates ?? 100;
  const baseline: AdaptivePlan = {
    klass,
    version: config.version,
    applied: false,
    weights: baselineWeights,
    enabledArms: [...bounds.allowedArms],
    maxCandidates: clamp(baselineCandidates, bounds.minCandidates, bounds.maxCandidates).value,
    reason: "fixed baseline",
    clamped: [],
  };

  if (klass === "empty") return { ...baseline, reason: "empty query: fixed baseline" };
  if (config.status !== "active") {
    return {
      ...baseline,
      reason: `adaptive config v${config.version} is ${config.status}: fixed baseline`,
    };
  }
  const profile = config.profiles[klass];
  if (!profile) return { ...baseline, reason: `no profile for ${klass}: fixed baseline` };

  const clamped: string[] = [];
  const merged = { ...baselineWeights, ...(profile.weights ?? {}) };
  const weights: Record<string, number> = {};
  for (const arm of Object.keys(merged).sort()) {
    if (!bounds.allowedArms.includes(arm)) {
      clamped.push(`${arm}: dropped (arm not allowed)`);
      continue;
    }
    const raw = merged[arm] as number;
    const result = clamp(raw, bounds.minWeight, bounds.maxWeight);
    weights[arm] = result.value;
    if (result.clamped) clamped.push(`${arm}: ${raw} → ${result.value}`);
  }

  const requested = new Set(profile.enabledArms ?? bounds.allowedArms);
  for (const arm of requested) {
    if (!bounds.allowedArms.includes(arm)) clamped.push(`${arm}: dropped (arm not allowed)`);
  }
  const enabledArms = bounds.allowedArms.filter((arm) => requested.has(arm));

  const requestedCandidates = profile.maxCandidates ?? baselineCandidates;
  const candidates = clamp(requestedCandidates, bounds.minCandidates, bounds.maxCandidates);
  if (candidates.clamped) {
    clamped.push(`candidates: ${requestedCandidates} → ${candidates.value}`);
  }

  return {
    klass,
    version: config.version,
    applied: true,
    weights,
    enabledArms,
    maxCandidates: candidates.value,
    reason: `profile for ${klass} applied (v${config.version})`,
    clamped,
  };
}

export interface QualityMetrics {
  hitRate: number;
  permissionViolations: number;
  revokedLeakage: number;
}

/** What the gate compared; carried by every decision so activation is auditable. */
export interface ActivationEvidence {
  fixed: QualityMetrics;
  adaptive: QualityMetrics;
}

export type ActivationDecision =
  | { activate: true; reason: string; evidence: ActivationEvidence }
  | {
      activate: false;
      code: "invalid-metrics" | "security-regression" | "no-improvement";
      reason: string;
      evidence: ActivationEvidence;
    };

/**
 * The evaluation gate (ADAPT-003): adaptive settings activate only when they
 * beat the fixed configuration on the dev benchmark and never regress the
 * security metrics.
 */
export function evaluateAdaptiveActivation(input: {
  fixed: QualityMetrics;
  adaptive: QualityMetrics;
}): ActivationDecision {
  const evidence: ActivationEvidence = {
    fixed: { ...input.fixed },
    adaptive: { ...input.adaptive },
  };
  const values = [
    input.fixed.hitRate,
    input.adaptive.hitRate,
    input.fixed.permissionViolations,
    input.adaptive.permissionViolations,
    input.fixed.revokedLeakage,
    input.adaptive.revokedLeakage,
  ];
  if (values.some((value) => !Number.isFinite(value) || value < 0)) {
    return {
      activate: false,
      code: "invalid-metrics",
      reason: "metrics must be finite and non-negative",
      evidence,
    };
  }
  if (input.adaptive.permissionViolations > 0 || input.adaptive.revokedLeakage > 0) {
    return {
      activate: false,
      code: "security-regression",
      reason: `security metrics regressed (${input.adaptive.permissionViolations} permission, ${input.adaptive.revokedLeakage} revoked)`,
      evidence,
    };
  }
  if (input.adaptive.hitRate <= input.fixed.hitRate) {
    return {
      activate: false,
      code: "no-improvement",
      reason: `hit rate ${input.adaptive.hitRate} does not beat fixed ${input.fixed.hitRate}`,
      evidence,
    };
  }
  return {
    activate: true,
    reason: `hit rate ${input.adaptive.hitRate} > fixed ${input.fixed.hitRate} with no security regression`,
    evidence,
  };
}

export interface AdaptiveChange {
  version: number;
  status: AdaptiveConfig["status"];
  reason: string;
  at: string;
}

/** One versioned configuration with the rationale that introduced it. */
export interface StoredAdaptiveChange {
  config: AdaptiveConfig;
  reason: string;
  at: string;
}

/** Serializable history; the on-disk format is validated by the settings store. */
export interface AdaptiveSettingsSnapshot {
  schemaVersion: 1;
  changes: StoredAdaptiveChange[];
}

/**
 * Versioned adaptive settings with their rationale and a rollback target
 * (ADAPT-002). Every change is appended; nothing is rewritten.
 */
export class AdaptiveSettingsStore {
  private readonly changes: StoredAdaptiveChange[];

  constructor(initial: AdaptiveConfig, at = "1970-01-01T00:00:00.000Z") {
    this.changes = [{ config: cloneConfig(initial), reason: "initial", at }];
  }

  /** Restores a persisted history; the snapshot is validated by the caller. */
  static fromSnapshot(snapshot: AdaptiveSettingsSnapshot): AdaptiveSettingsStore {
    const first = snapshot.changes[0];
    if (!first) throw new Error("adaptive history must not be empty");
    const store = new AdaptiveSettingsStore(first.config, first.at);
    store.changes.length = 0;
    for (const change of snapshot.changes) {
      store.changes.push({
        config: cloneConfig(change.config),
        reason: change.reason,
        at: change.at,
      });
    }
    return store;
  }

  snapshot(): AdaptiveSettingsSnapshot {
    return {
      schemaVersion: 1,
      changes: this.changes.map((change) => ({
        config: cloneConfig(change.config),
        reason: change.reason,
        at: change.at,
      })),
    };
  }

  current(): AdaptiveConfig {
    return this.changes[this.changes.length - 1]?.config as AdaptiveConfig;
  }

  history(): readonly AdaptiveChange[] {
    return this.changes.map(({ config, reason, at }) => ({
      version: config.version,
      status: config.status,
      reason,
      at,
    }));
  }

  /** Adds a candidate version; never active by itself. */
  propose(profiles: AdaptiveConfig["profiles"], reason: string, at: string): AdaptiveConfig {
    const next: AdaptiveConfig = {
      schemaVersion: 1,
      version: this.current().version + 1,
      status: "candidate",
      profiles: { ...profiles },
    };
    this.changes.push({ config: next, reason, at });
    return next;
  }

  /**
   * Activates the latest candidate only with a passing gate decision. The
   * decision must carry the evidence produced by evaluateAdaptiveActivation;
   * the runtime check rejects untyped callers that skip the gate.
   */
  activate(decision: ActivationDecision, at: string): AdaptiveConfig | undefined {
    const current = this.current();
    if (!decision.activate || !decision.evidence || current.status !== "candidate") {
      return undefined;
    }
    const next: AdaptiveConfig = {
      ...current,
      status: "active",
      activation: { decidedAt: at, decision: decision.reason },
    };
    this.changes.push({ config: next, reason: decision.reason, at });
    return next;
  }

  /** Restores an earlier configuration as a new version; history is kept. */
  rollback(toVersion: number, reason: string, at: string): AdaptiveConfig | undefined {
    // The same version can appear twice (candidate, then active): take the latest.
    let target: StoredAdaptiveChange | undefined;
    for (let index = this.changes.length - 1; index >= 0; index -= 1) {
      const change = this.changes[index];
      if (change?.config.version === toVersion) {
        target = change;
        break;
      }
    }
    if (!target) return undefined;
    const next: AdaptiveConfig = {
      ...cloneConfig(target.config),
      version: this.current().version + 1,
    };
    this.changes.push({ config: next, reason, at });
    return next;
  }
}

function cloneConfig(config: AdaptiveConfig): AdaptiveConfig {
  return {
    ...config,
    ...(config.activation ? { activation: { ...config.activation } } : {}),
    profiles: Object.fromEntries(
      Object.entries(config.profiles).map(([klass, profile]) => [
        klass,
        {
          ...profile,
          ...(profile?.weights ? { weights: { ...profile.weights } } : {}),
          ...(profile?.enabledArms ? { enabledArms: [...profile.enabledArms] } : {}),
        },
      ]),
    ),
  };
}

export interface UsageSignal {
  documentId: string;
  scopeKey: string;
  status: "active" | "revoked" | "superseded" | "expired" | "quarantined" | "disabled";
  expiresAt?: string;
  clickedAt: string;
}

export interface FilteredSignals {
  usable: UsageSignal[];
  rejected: { documentId: string; reason: string }[];
}

/**
 * Only active, in-scope and unexpired documents may feed adaptive learning
 * (ADAPT-006). Everything else is rejected with a reason.
 */
export function filterLearningSignals(
  signals: readonly UsageSignal[],
  options: { scopeKey: string; now: string },
): FilteredSignals {
  const nowMs = Date.parse(options.now);
  const usable: UsageSignal[] = [];
  const rejected: { documentId: string; reason: string }[] = [];
  for (const signal of signals) {
    if (signal.status !== "active") {
      rejected.push({ documentId: signal.documentId, reason: `status ${signal.status}` });
    } else if (signal.scopeKey !== options.scopeKey) {
      rejected.push({ documentId: signal.documentId, reason: "out of scope" });
    } else if (
      signal.expiresAt !== undefined &&
      (Number.isNaN(Date.parse(signal.expiresAt)) || Date.parse(signal.expiresAt) <= nowMs)
    ) {
      rejected.push({ documentId: signal.documentId, reason: "expired" });
    } else {
      usable.push(signal);
    }
  }
  return { usable, rejected };
}

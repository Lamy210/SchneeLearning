import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import {
  type AdaptiveConfig,
  AdaptiveSettingsStore,
  DEFAULT_BOUNDS,
  evaluateAdaptiveActivation,
  filterLearningSignals,
  selectAdaptivePlan,
} from "../../src/retrieval/adaptive.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

const BASELINE = { bm25: 1, trigram: 0.8, feature: 0.6 };

function config(overrides: Partial<AdaptiveConfig> = {}): AdaptiveConfig {
  return {
    schemaVersion: 1,
    version: 2,
    status: "active",
    profiles: {},
    ...overrides,
  };
}

describe("adaptive query planning", () => {
  it("suppresses dense and trigram weights for identifier queries", () => {
    const plan = selectAdaptivePlan(
      "identifier",
      config({
        profiles: { identifier: { weights: { bm25: 0.4, trigram: 0.2, feature: 0.1 } } },
      }),
      { baselineWeights: BASELINE },
    );
    expect(plan.applied).toBe(true);
    expect(plan.weights).toEqual({ bm25: 0.4, trigram: 0.2, feature: 0.1 });
    expect(plan.reason).toContain("identifier");
  });

  it("keeps trigram and bm25 enabled for Japanese natural language", () => {
    const plan = selectAdaptivePlan(
      "natural",
      config({ profiles: { natural: { weights: { trigram: 1.2 } } } }),
      { baselineWeights: BASELINE },
    );
    expect(plan.enabledArms).toContain("trigram");
    expect(plan.enabledArms).toContain("bm25");
    expect(plan.weights.trigram).toBe(1.2);
    expect(plan.weights.bm25).toBe(1);
  });

  it("clamps weights and candidate caps into the configured bounds", () => {
    const plan = selectAdaptivePlan(
      "natural",
      config({
        profiles: {
          natural: { weights: { bm25: 99, feature: -5, dense: 1 }, maxCandidates: 1000 },
        },
      }),
      { baselineWeights: BASELINE },
    );
    expect(plan.weights.bm25).toBe(DEFAULT_BOUNDS.maxWeight);
    expect(plan.weights.feature).toBe(0);
    expect(plan.weights.dense).toBeUndefined();
    expect(plan.maxCandidates).toBe(DEFAULT_BOUNDS.maxCandidates);
    expect(plan.clamped).toEqual(
      expect.arrayContaining([
        `bm25: 99 → ${DEFAULT_BOUNDS.maxWeight}`,
        "feature: -5 → 0",
        "dense: dropped (arm not allowed)",
        `candidates: 1000 → ${DEFAULT_BOUNDS.maxCandidates}`,
      ]),
    );
  });

  it("falls back to the fixed baseline for inactive configs, missing profiles and empty queries", () => {
    const candidate = selectAdaptivePlan(
      "natural",
      config({ status: "candidate", profiles: { natural: { weights: { bm25: 2 } } } }),
      { baselineWeights: BASELINE },
    );
    expect(candidate.applied).toBe(false);
    expect(candidate.weights).toEqual(BASELINE);
    expect(candidate.reason).toContain("candidate");

    const missing = selectAdaptivePlan("mixed", config(), { baselineWeights: BASELINE });
    expect(missing.applied).toBe(false);
    expect(missing.weights).toEqual(BASELINE);

    const empty = selectAdaptivePlan("empty", config(), { baselineWeights: BASELINE });
    expect(empty.applied).toBe(false);
  });

  it("is deterministic for the same input", () => {
    const cfg = config({ profiles: { natural: { weights: { trigram: 1.1 }, maxCandidates: 30 } } });
    expect(selectAdaptivePlan("natural", cfg, { baselineWeights: BASELINE })).toEqual(
      selectAdaptivePlan("natural", cfg, { baselineWeights: BASELINE }),
    );
  });
});

describe("adaptive activation gate", () => {
  const fixed = { hitRate: 0.6, permissionViolations: 0, revokedLeakage: 0 };

  it("activates only when the adaptive setting beats the fixed one", () => {
    expect(
      evaluateAdaptiveActivation({
        fixed,
        adaptive: { hitRate: 0.7, permissionViolations: 0, revokedLeakage: 0 },
      }),
    ).toEqual(expect.objectContaining({ activate: true }));
  });

  it("rejects equal or worse hit rates", () => {
    expect(
      evaluateAdaptiveActivation({
        fixed,
        adaptive: { hitRate: 0.6, permissionViolations: 0, revokedLeakage: 0 },
      }),
    ).toEqual(expect.objectContaining({ activate: false, code: "no-improvement" }));
  });

  it("rejects any security regression even with a better hit rate", () => {
    for (const regression of [{ permissionViolations: 1 }, { revokedLeakage: 1 }]) {
      expect(
        evaluateAdaptiveActivation({
          fixed,
          adaptive: { hitRate: 0.9, permissionViolations: 0, revokedLeakage: 0, ...regression },
        }),
      ).toEqual(expect.objectContaining({ activate: false, code: "security-regression" }));
    }
  });

  it("rejects invalid metrics", () => {
    expect(
      evaluateAdaptiveActivation({
        fixed,
        adaptive: { hitRate: Number.NaN, permissionViolations: 0, revokedLeakage: 0 },
      }),
    ).toEqual(expect.objectContaining({ activate: false, code: "invalid-metrics" }));
  });
});

describe("adaptive settings history", () => {
  it("keeps candidates inactive until the gate passes, then allows rollback", () => {
    const store = new AdaptiveSettingsStore(config({ version: 1, status: "active" }), "t0");
    const proposed = store.propose({ natural: { weights: { trigram: 1.5 } } }, "tune", "t1");
    expect(proposed.version).toBe(2);
    expect(proposed.status).toBe("candidate");
    expect(store.current().status).toBe("candidate");

    const gate = (hitRate: number) =>
      evaluateAdaptiveActivation({
        fixed: { hitRate: 0.5, permissionViolations: 0, revokedLeakage: 0 },
        adaptive: { hitRate, permissionViolations: 0, revokedLeakage: 0 },
      });
    expect(store.activate(gate(0.4), "t2")).toBeUndefined();
    // A decision without gate evidence is rejected at runtime too.
    expect(store.activate({ activate: true, reason: "trust me" } as never, "t2")).toBeUndefined();
    const active = store.activate(gate(0.8), "t3");
    expect(active?.status).toBe("active");
    expect(active?.version).toBe(2);

    const rolledBack = store.rollback(1, "regression found", "t4");
    expect(rolledBack?.version).toBe(3);
    expect(rolledBack?.status).toBe("active");
    expect(rolledBack?.profiles).toEqual({});
    expect(store.history().map((entry) => entry.version)).toEqual([1, 2, 2, 3]);
  });

  it("ignores rollback to unknown versions", () => {
    const store = new AdaptiveSettingsStore(config({ version: 1 }), "t0");
    expect(store.rollback(9, "nope", "t1")).toBeUndefined();
  });
});

describe("adaptive learning signals", () => {
  const now = "2026-12-19T00:00:00.000Z";

  it("rejects revoked, out-of-scope, expired and disabled documents", () => {
    const { usable, rejected } = filterLearningSignals(
      [
        { documentId: "ok", scopeKey: "s", status: "active", clickedAt: now },
        { documentId: "revoked", scopeKey: "s", status: "revoked", clickedAt: now },
        { documentId: "other", scopeKey: "t", status: "active", clickedAt: now },
        {
          documentId: "expired",
          scopeKey: "s",
          status: "active",
          expiresAt: "2026-12-18T00:00:00.000Z",
          clickedAt: now,
        },
        { documentId: "disabled", scopeKey: "s", status: "disabled", clickedAt: now },
      ],
      { scopeKey: "s", now },
    );
    expect(usable.map((signal) => signal.documentId)).toEqual(["ok"]);
    expect(rejected).toEqual([
      { documentId: "revoked", reason: "status revoked" },
      { documentId: "other", reason: "out of scope" },
      { documentId: "expired", reason: "expired" },
      { documentId: "disabled", reason: "status disabled" },
    ]);
  });
});

describe("search engine with an adaptive plan", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openDatabase(":memory:");
    migrate(db);
  });

  afterEach(() => {
    db.close();
  });

  it("records the applied plan and honors the enabled arms", () => {
    const engine = new SearchEngine(db, BASELINE, 60, {
      config: config({
        profiles: {
          natural: { enabledArms: ["trigram"], weights: { trigram: 1.2 }, maxCandidates: 20 },
        },
      }),
    });
    engine.upsertDocument({
      id: "doc",
      kind: "lesson",
      scopeKey: "org-a__repo-a",
      title: "Cache notes",
      text: "When updating a cache key, document how stale entries are removed.",
    });
    engine.rebuildFeatures();

    const result = engine.search("cache key", { scopeKey: "org-a__repo-a" });
    expect(result.plan.adaptive).toEqual(expect.objectContaining({ version: 2, applied: true }));
    expect(result.plan.adaptive?.reason).toContain("natural");
    expect(result.plan.arms).toEqual(["trigram"]);
  });

  it("uses the fixed baseline when no adaptive config is provided", () => {
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "doc",
      kind: "lesson",
      scopeKey: "org-a__repo-a",
      title: "Cache notes",
      text: "cache key handling",
    });
    const result = engine.search("cache", { scopeKey: "org-a__repo-a" });
    expect(result.plan.adaptive).toBeUndefined();
  });
});

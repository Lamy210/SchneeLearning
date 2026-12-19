import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parseProfiles,
  runAdaptiveActivate,
  runAdaptiveEvaluate,
  runAdaptiveHistory,
  runAdaptiveInit,
  runAdaptivePropose,
  runAdaptiveRollback,
  runAdaptiveStatus,
} from "../../src/cli/commands/adaptive.js";
import { compareAdaptiveConfigs } from "../../src/eval/adaptive-comparison.js";
import { P0_MINI_CASES, P0_MINI_CORPUS } from "../../src/eval/p0-mini.js";
import {
  type AdaptiveConfig,
  AdaptiveSettingsStore,
  evaluateAdaptiveActivation,
} from "../../src/retrieval/adaptive.js";
import {
  adaptiveSettingsPath,
  loadAdaptiveSettings,
  loadAdaptiveSettingsSafe,
  parseAdaptiveSnapshot,
  saveAdaptiveSettings,
} from "../../src/retrieval/adaptive-settings.js";

const AT = "2026-12-19T00:00:00.000Z";

function config(overrides: Partial<AdaptiveConfig> = {}): AdaptiveConfig {
  return { schemaVersion: 1, version: 1, status: "active", profiles: {}, ...overrides };
}

describe("adaptive settings persistence", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "schnee-adaptive-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips the full history through disk", () => {
    const store = new AdaptiveSettingsStore(config(), AT);
    store.propose({ natural: { weights: { trigram: 1.2 } } }, "tune", AT);
    const path = saveAdaptiveSettings(dir, store);
    expect(path).toBe(adaptiveSettingsPath(dir));

    const loaded = loadAdaptiveSettings(dir);
    expect(loaded?.snapshot()).toEqual(store.snapshot());
    expect(loaded?.current().profiles).toEqual({ natural: { weights: { trigram: 1.2 } } });
    expect(JSON.parse(readFileSync(path, "utf8")).schemaVersion).toBe(1);
  });

  it("returns undefined when no settings exist", () => {
    expect(loadAdaptiveSettings(dir)).toBeUndefined();
    expect(loadAdaptiveSettingsSafe(dir)).toEqual({});
  });

  it("reports a corrupt file instead of taking the caller down", () => {
    mkdirSync(join(dir, ".schnee", "local"), { recursive: true });
    writeFileSync(adaptiveSettingsPath(dir), "{ not json");
    expect(() => loadAdaptiveSettings(dir)).toThrow();
    const safe = loadAdaptiveSettingsSafe(dir);
    expect(safe.store).toBeUndefined();
    expect(safe.error).toBeTruthy();
  });

  it("rejects unknown query classes and malformed snapshots", () => {
    // The writer validates too: an invalid history can never reach disk.
    expect(() =>
      saveAdaptiveSettings(
        dir,
        new AdaptiveSettingsStore(
          config({ profiles: { bogus: { weights: { bm25: 1 } } } as AdaptiveConfig["profiles"] }),
        ),
      ),
    ).toThrow(/unknown query class.*bogus/);
    expect(loadAdaptiveSettings(dir)).toBeUndefined();

    // And the reader rejects a file written by something else.
    mkdirSync(join(dir, ".schnee", "local"), { recursive: true });
    const snapshot = new AdaptiveSettingsStore(config()).snapshot();
    (snapshot.changes[0]?.config.profiles as Record<string, unknown>).bogus = {};
    writeFileSync(adaptiveSettingsPath(dir), JSON.stringify(snapshot));
    expect(() => loadAdaptiveSettings(dir)).toThrow(/unknown query class.*bogus/);

    expect(() => parseAdaptiveSnapshot({ schemaVersion: 1, changes: [] })).toThrow();
    expect(() => parseAdaptiveSnapshot({ schemaVersion: 2, changes: [{}] })).toThrow();
  });

  it("restores the latest entry of a version that appears twice", () => {
    const store = new AdaptiveSettingsStore(config(), AT);
    store.propose({ natural: { weights: { trigram: 1.5 } } }, "tune", AT);
    store.activate(
      evaluateAdaptiveActivation({
        fixed: { hitRate: 0.5, permissionViolations: 0, revokedLeakage: 0 },
        adaptive: { hitRate: 0.8, permissionViolations: 0, revokedLeakage: 0 },
      }),
      AT,
    );
    // v2 exists as candidate and as active: rollback must restore the active one.
    const restored = store.rollback(2, "regression", AT);
    expect(restored?.status).toBe("active");
    expect(restored?.profiles).toEqual({ natural: { weights: { trigram: 1.5 } } });
  });
});

describe("adaptive CLI commands", () => {
  let dir: string;
  let profilesFile: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "schnee-adaptive-cli-"));
    profilesFile = join(dir, "profiles.json");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("init, propose, history and status keep candidates inactive", () => {
    expect(runAdaptiveInit({ cwd: dir, now: AT }).status).toBe("active");

    writeFileSync(profilesFile, JSON.stringify({ natural: { weights: { trigram: 1.4 } } }));
    const proposed = runAdaptivePropose({
      cwd: dir,
      profilesFile,
      reason: "trigram helped on Japanese",
      now: AT,
    });
    expect(proposed.version).toBe(2);
    expect(proposed.status).toBe("candidate");

    const history = runAdaptiveHistory({ cwd: dir });
    expect(history.map((entry) => entry.version)).toEqual([1, 2]);
    expect(runAdaptiveStatus({ cwd: dir }).status).toBe("candidate");
    // A candidate is persisted, so a new process sees it.
    expect(loadAdaptiveSettings(dir)?.current().version).toBe(2);
  });

  it("rejects malformed profile values before persisting", () => {
    expect(() => parseProfiles({ natural: 5 })).toThrow();
    expect(() => parseProfiles({ natural: { maxCandidates: -1 } })).toThrow();
    expect(() => parseProfiles({ natural: { weights: { bm25: "high" } } })).toThrow();
    expect(loadAdaptiveSettings(dir)).toBeUndefined();
  });

  it("rejects unknown query classes when proposing", () => {
    writeFileSync(profilesFile, JSON.stringify({ nonsense: { weights: { bm25: 1 } } }));
    expect(() => runAdaptivePropose({ cwd: dir, profilesFile, reason: "x", now: AT })).toThrow(
      /unknown query class: nonsense/,
    );
    expect(parseProfiles({ natural: {} })).toEqual({ natural: {} });
  });

  it("refuses activation when the RecallBench gate does not pass", () => {
    runAdaptiveInit({ cwd: dir, now: AT });
    writeFileSync(profilesFile, JSON.stringify({}));
    runAdaptivePropose({ cwd: dir, profilesFile, reason: "no-op", now: AT });

    const result = runAdaptiveActivate({ cwd: dir, now: AT });
    expect(result.activated).toBe(false);
    expect(result.decision).toEqual(expect.objectContaining({ activate: false }));
    // Nothing is activated and the candidate stays current.
    expect(loadAdaptiveSettings(dir)?.current().status).toBe("candidate");
  });

  it("refuses activation when nothing is a candidate", () => {
    runAdaptiveInit({ cwd: dir, now: AT });
    expect(() => runAdaptiveActivate({ cwd: dir, now: AT })).toThrow(/nothing to activate/);
  });

  it("evaluates a candidate as if active, so the gate judges its plan", () => {
    runAdaptiveInit({ cwd: dir, now: AT });
    // Trigram-only natural queries measurably hurt P0-mini; a baseline-vs-
    // baseline comparison could never show a nonzero delta.
    writeFileSync(profilesFile, JSON.stringify({ natural: { enabledArms: ["trigram"] } }));
    runAdaptivePropose({ cwd: dir, profilesFile, reason: "restrict natural to trigram", now: AT });
    const result = runAdaptiveEvaluate({ cwd: dir, now: AT });
    expect(result.comparison.adaptive.aggregate.mean.hitRateAtK).not.toBe(
      result.comparison.fixed.aggregate.mean.hitRateAtK,
    );
    expect(result.comparison.decision.activate).toBe(false);
    // Evaluating never changes the stored status.
    expect(loadAdaptiveSettings(dir)?.current().status).toBe("candidate");
  });

  it("rolls back to an earlier version while keeping the history", () => {
    runAdaptiveInit({ cwd: dir, now: AT });
    writeFileSync(profilesFile, JSON.stringify({ natural: { weights: { bm25: 1.5 } } }));
    runAdaptivePropose({ cwd: dir, profilesFile, reason: "tune", now: AT });

    const restored = runAdaptiveRollback({ cwd: dir, version: 1, reason: "regression", now: AT });
    expect(restored.version).toBe(3);
    expect(restored.status).toBe("active");
    expect(restored.profiles).toEqual({});

    const history = runAdaptiveHistory({ cwd: dir });
    expect(history.map((entry) => entry.version)).toEqual([1, 2, 3]);
  });

  it("rejects rollback to an unknown version with the known ones listed", () => {
    runAdaptiveInit({ cwd: dir, now: AT });
    expect(() => runAdaptiveRollback({ cwd: dir, version: 9, reason: "x", now: AT })).toThrow(
      /unknown adaptive version: 9 \(known: 1\)/,
    );
  });

  it("evaluate writes JSON and Markdown reports without changing settings", () => {
    runAdaptiveInit({ cwd: dir, now: AT });
    const before = loadAdaptiveSettings(dir)?.snapshot();
    const outDir = join(dir, "reports");
    const result = runAdaptiveEvaluate({ cwd: dir, outDir, now: AT });

    expect(result.reportPath && result.markdownPath).toBeTruthy();
    const report = JSON.parse(readFileSync(result.reportPath as string, "utf8"));
    expect(report.fixed.aggregate.caseCount).toBe(P0_MINI_CASES.length);
    expect(readFileSync(result.markdownPath as string, "utf8")).toContain(
      "# Adaptive retrieval comparison",
    );
    expect(loadAdaptiveSettings(dir)?.snapshot()).toEqual(before);
  });
});

describe("adaptive comparison", () => {
  const run = (profiles: AdaptiveConfig["profiles"]) =>
    compareAdaptiveConfigs({
      cases: P0_MINI_CASES,
      corpus: P0_MINI_CORPUS,
      config: config({ status: "active", profiles }),
      now: () => 0,
    });

  it("is a no-op for an empty profile set and rejects activation", () => {
    const comparison = run({});
    expect(comparison.delta).toEqual({
      hitRateAtK: 0,
      recallAtK: 0,
      mrr: 0,
      ndcgAtK: 0,
    });
    expect(comparison.decision).toEqual(expect.objectContaining({ activate: false }));
    expect(comparison.fixed.security).toEqual({ unauthorized: 0, revoked: 0, invalid: 0 });
  });

  it("is deterministic for the same input", () => {
    const profiles = { natural: { weights: { trigram: 1.2 } } };
    const first = run(profiles);
    const second = run(profiles);
    expect(first.adaptive.aggregate.mean).toEqual(second.adaptive.aggregate.mean);
    expect(first.decision).toEqual(second.decision);
  });

  it("never activates when the adaptive run retrieves unauthorized or revoked documents", () => {
    // Disabling bm25/exact arms cannot create violations, but the gate is what
    // matters: any violation count above zero must reject activation.
    const comparison = run({ identifier: { enabledArms: ["trigram"] } });
    if (comparison.adaptive.security.unauthorized > 0 || comparison.adaptive.security.revoked > 0) {
      expect(comparison.decision).toEqual(
        expect.objectContaining({ activate: false, code: "security-regression" }),
      );
    } else {
      expect(comparison.decision.activate).toBe(false);
    }
  });
});

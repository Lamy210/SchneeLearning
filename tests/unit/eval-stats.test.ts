import { describe, expect, it } from "vitest";
import {
  achievedPower,
  holmCorrection,
  minimumDetectableEffect,
  normalCdf,
  normalQuantile,
  pairedBootstrap,
  wilsonInterval,
} from "../../src/eval/stats.js";

describe("normal distribution helpers", () => {
  it("inverts the CDF", () => {
    expect(normalQuantile(0.5)).toBeCloseTo(0, 6);
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5);
    expect(normalQuantile(0.025)).toBeCloseTo(-1.959964, 5);
    expect(normalQuantile(0.9)).toBeCloseTo(1.281552, 5);
    expect(() => normalQuantile(0)).toThrow();
    expect(() => normalQuantile(1)).toThrow();
  });

  it("computes the CDF", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 5);
    expect(normalCdf(-1.96)).toBeCloseTo(0.025, 5);
    expect(normalCdf(3)).toBeCloseTo(0.99865, 5);
  });
});

describe("wilson interval", () => {
  it("brackets a proportion and stays inside [0, 1]", () => {
    const [low, high] = wilsonInterval(50, 100);
    expect(low).toBeCloseTo(0.4038, 3);
    expect(high).toBeCloseTo(0.5962, 3);
    expect(wilsonInterval(0, 10)[0]).toBe(0);
    expect(wilsonInterval(10, 10)[1]).toBe(1);
    expect(wilsonInterval(0, 0)).toEqual([0, 1]);
  });
});

describe("paired bootstrap", () => {
  it("detects a consistent improvement with a small p-value", () => {
    const before = Array.from({ length: 20 }, (_, index) => 0.5 + (index % 3) * 0.05);
    const after = before.map((value, index) => value + 0.1 + (index % 4) * 0.02);
    const result = pairedBootstrap(before, after);
    expect(result.samples).toBe(20);
    expect(result.meanDifference).toBeLessThan(0);
    expect(result.ci[1]).toBeLessThan(0);
    expect(result.pValue).toBeLessThan(0.05);
    expect(Math.abs(result.effectSize)).toBeGreaterThan(1);
  });

  it("does not distinguish identical arms", () => {
    const values = [0.1, 0.4, 0.35, 0.8, 0.2];
    const result = pairedBootstrap(values, values);
    expect(result.meanDifference).toBe(0);
    expect(result.ci).toEqual([0, 0]);
    expect(result.pValue).toBe(1);
    expect(result.effectSize).toBe(0);
  });

  it("is deterministic for a seed and validates pairing", () => {
    const a = [3, 1, 4, 1, 5, 9, 2, 6];
    const b = [2, 1, 3, 1, 4, 8, 1, 5];
    expect(pairedBootstrap(a, b, { seed: 7 })).toEqual(pairedBootstrap(a, b, { seed: 7 }));
    expect(() => pairedBootstrap([1, 2], [1])).toThrow(/equal length/);
  });

  it("pins an analytically known resample distribution", () => {
    // Every difference is 1, so every resample is exactly 1: the CI is a
    // point and the two-sided p-value is 2 / (iterations + 1) with no RNG
    // dependence at all.
    const result = pairedBootstrap([2, 2, 2, 2, 2], [1, 1, 1, 1, 1], { iterations: 999 });
    expect(result.insufficientData).toBe(false);
    expect(result.meanDifference).toBe(1);
    expect(result.ci).toEqual([1, 1]);
    expect(result.pValue).toBeCloseTo(2 / 1000, 10);
    expect(result.effectSize).toBe(Number.POSITIVE_INFINITY);
  });

  it("shrinks the CI as pairs are added", () => {
    const noise = [0.5, -0.3, 0.8, -0.1, 0.2, -0.6, 0.4, 0.1];
    const baseline = [0.3, 0.2, 0.1, 0.4, 0.2, 0.3, 0.1, 0.2];
    const small = pairedBootstrap(noise.slice(0, 4), baseline.slice(0, 4), { seed: 1 });
    const large = pairedBootstrap(noise, baseline, { seed: 1 });
    const width = (ci: [number, number]) => ci[1] - ci[0];
    expect(width(large.ci)).toBeLessThan(width(small.ci));
  });

  it("flags a single pair as insufficient instead of overstating evidence", () => {
    const result = pairedBootstrap([5], [1]);
    expect(result).toMatchObject({
      samples: 1,
      insufficientData: true,
      meanDifference: 4,
      pValue: 1,
      effectSize: 0,
      ci: [4, 4],
    });
    expect(pairedBootstrap([], []).insufficientData).toBe(true);
  });

  it("rejects invalid options and non-finite samples", () => {
    expect(() => pairedBootstrap([1, 2], [1, 2], { iterations: 0 })).toThrow(/positive integer/);
    expect(() => pairedBootstrap([1, 2], [1, 2], { iterations: -5 })).toThrow(/positive integer/);
    expect(() => pairedBootstrap([1, 2], [1, 2], { alpha: 2 })).toThrow(/alpha/);
    expect(() => pairedBootstrap([Number.NaN, 2], [1, 2])).toThrow(/finite/);
  });
});

describe("holm correction", () => {
  it("is monotone, capped at one and preserves the input order", () => {
    const { adjusted, rejected } = holmCorrection([0.01, 0.04, 0.03]);
    expect(adjusted).toEqual([
      expect.closeTo(0.03, 10),
      expect.closeTo(0.06, 10),
      expect.closeTo(0.06, 10),
    ]);
    expect(rejected).toEqual([true, false, false]);
  });

  it("handles ties deterministically and rejects invalid p-values", () => {
    const tied = holmCorrection([0.02, 0.02], 0.05);
    expect(tied.adjusted).toEqual([expect.closeTo(0.04, 10), expect.closeTo(0.04, 10)]);
    expect(tied.rejected).toEqual([true, true]);
    expect(() => holmCorrection([0.1, Number.NaN])).toThrow(/p-value/);
    expect(() => holmCorrection([-0.1])).toThrow(/p-value/);
    expect(() => holmCorrection([0.1], 0)).toThrow(/alpha/);
  });

  it("never rejects more than the step-down allows", () => {
    const { rejected } = holmCorrection([0.04, 0.01, 0.03], 0.05);
    // Sorted: 0.01 (m=3 → 0.0167) rejects, 0.03 (m=2 → 0.025) does not.
    expect(rejected).toEqual([false, true, false]);
    expect(holmCorrection([]).adjusted).toEqual([]);
  });
});

describe("power analysis", () => {
  it("shrinks the MDE as the sample grows", () => {
    const small = minimumDetectableEffect({ sd: 0.5, n: 10 });
    const large = minimumDetectableEffect({ sd: 0.5, n: 100 });
    expect(large).toBeLessThan(small);
    expect(small).toBeGreaterThan(0);
    expect(minimumDetectableEffect({ sd: 0.5, n: 0 })).toBe(Number.POSITIVE_INFINITY);
    expect(() => minimumDetectableEffect({ sd: -1, n: 10 })).toThrow(/sd/);
    expect(() => minimumDetectableEffect({ sd: 1, n: 10, alpha: 0 })).toThrow(/alpha/);
    expect(() => minimumDetectableEffect({ sd: 1, n: 10, power: 1 })).toThrow(/power/);
  });

  it("has roughly the target power at the MDE", () => {
    const sd = 0.4;
    const n = 40;
    const mde = minimumDetectableEffect({ sd, n, power: 0.8 });
    expect(achievedPower({ effect: mde, sd, n })).toBeCloseTo(0.8, 1);
    expect(achievedPower({ effect: mde * 2, sd, n })).toBeGreaterThan(0.95);
    expect(achievedPower({ effect: 0, sd, n })).toBeCloseTo(0.05, 2);
    expect(achievedPower({ effect: 1, sd: 0, n })).toBe(0);
  });
});

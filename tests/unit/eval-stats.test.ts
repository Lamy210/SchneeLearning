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

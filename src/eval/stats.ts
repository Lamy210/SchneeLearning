import { seededRandom } from "./random.js";

/** Standard normal quantile, Acklam's rational approximation (relative error < 1e-9). */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) throw new Error(`normalQuantile requires 0 < p < 1, got ${p}`);
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
    -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const low = 0.02425;

  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    const numerator =
      (((((c[0] as number) * q + (c[1] as number)) * q + (c[2] as number)) * q + (c[3] as number)) *
        q +
        (c[4] as number)) *
        q +
      (c[5] as number);
    const denominator =
      ((((d[0] as number) * q + (d[1] as number)) * q + (d[2] as number)) * q + (d[3] as number)) *
        q +
      1;
    return numerator / denominator;
  }
  if (p > 1 - low) return -normalQuantile(1 - p);

  const q = p - 0.5;
  const r = q * q;
  const numerator =
    ((((((a[0] as number) * r + (a[1] as number)) * r + (a[2] as number)) * r + (a[3] as number)) *
      r +
      (a[4] as number)) *
      r +
      (a[5] as number)) *
    q;
  const denominator =
    (((((b[0] as number) * r + (b[1] as number)) * r + (b[2] as number)) * r + (b[3] as number)) *
      r +
      (b[4] as number)) *
      r +
    1;
  return numerator / denominator;
}

/** Standard normal CDF via the complementary error function. */
export function normalCdf(x: number): number {
  // Abramowitz & Stegun 7.1.26, |error| <= 1.5e-7.
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const erf = 1 - poly * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** Wilson score interval for a proportion. */
export function wilsonInterval(successes: number, total: number, z = 1.96): [number, number] {
  if (total === 0) return [0, 1];
  const p = successes / total;
  const denominator = 1 + (z * z) / total;
  const center = (p + (z * z) / (2 * total)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denominator;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

export interface BootstrapOptions {
  iterations?: number;
  seed?: number;
  alpha?: number;
}

export interface PairedBootstrapResult {
  samples: number;
  /** Too few pairs to estimate an effect: p is 1 and the effect size is 0. */
  insufficientData: boolean;
  /** Observed mean of a - b. */
  meanDifference: number;
  ci: [number, number];
  /** Two-sided bootstrap p-value with the +1 correction. */
  pValue: number;
  /** Cohen's dz = mean difference / sd of the differences. */
  effectSize: number;
}

function assertUnitInterval(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0 || value >= 1) {
    throw new Error(`${label} must be in (0, 1), got ${value}`);
  }
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Paired resampling of the case-level differences (対応ブートストラップ). */
export function pairedBootstrap(
  a: readonly number[],
  b: readonly number[],
  options: BootstrapOptions = {},
): PairedBootstrapResult {
  if (a.length !== b.length) throw new Error("paired samples must have equal length");
  const differences = a.map((value, index) => value - (b[index] as number));
  if (differences.some((value) => !Number.isFinite(value))) {
    throw new Error("paired samples must be finite numbers");
  }
  const n = differences.length;
  const observed = mean(differences);
  if (n === 0) {
    return {
      samples: 0,
      insufficientData: true,
      meanDifference: 0,
      ci: [0, 0],
      pValue: 1,
      effectSize: 0,
    };
  }
  const iterations = options.iterations ?? 2000;
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new Error(`iterations must be a positive integer, got ${iterations}`);
  }
  const alpha = options.alpha ?? 0.05;
  assertUnitInterval(alpha, "alpha");

  if (n < 2) {
    // One pair cannot support a resampling test or a standardized effect.
    return {
      samples: n,
      insufficientData: true,
      meanDifference: observed,
      ci: [observed, observed],
      pValue: 1,
      effectSize: 0,
    };
  }
  const sd = Math.sqrt(
    differences.reduce((sum, value) => sum + (value - observed) ** 2, 0) / (n - 1),
  );
  const effectSize =
    sd === 0
      ? observed === 0
        ? 0
        : Math.sign(observed) * Number.POSITIVE_INFINITY
      : observed / sd;

  const random = seededRandom(options.seed ?? 42);
  const resampled: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let sum = 0;
    for (let index = 0; index < n; index += 1) {
      sum += differences[Math.floor(random() * n)] as number;
    }
    resampled.push(sum / n);
  }
  resampled.sort((x, y) => x - y);
  const at = (q: number): number =>
    resampled[Math.min(iterations - 1, Math.max(0, Math.floor(q * (iterations - 1))))] ?? 0;
  const le = resampled.filter((value) => value <= 0).length;
  const ge = resampled.filter((value) => value >= 0).length;
  const pValue = Math.min(1, (2 * (Math.min(le, ge) + 1)) / (iterations + 1));
  return {
    samples: n,
    insufficientData: false,
    meanDifference: observed,
    ci: [at(alpha / 2), at(1 - alpha / 2)],
    pValue,
    effectSize,
  };
}

export interface HolmResult {
  /** Adjusted p-values in the input order, monotone and capped at 1. */
  adjusted: number[];
  rejected: boolean[];
}

/** Holm-Bonferroni step-down correction (多重比較補正). */
export function holmCorrection(pValues: readonly number[], alpha = 0.05): HolmResult {
  for (const p of pValues) {
    if (!Number.isFinite(p) || p < 0 || p > 1) throw new Error(`invalid p-value: ${p}`);
  }
  assertUnitInterval(alpha, "alpha");
  const m = pValues.length;
  const order = pValues
    .map((p, index) => ({ p, index }))
    .sort((x, y) => x.p - y.p || x.index - y.index);
  const adjusted = new Array<number>(m).fill(1);
  let running = 0;
  order.forEach((entry, rank) => {
    running = Math.max(running, Math.min(1, (m - rank) * entry.p));
    adjusted[entry.index] = running;
  });
  const rejected = pValues.map((p, index) => {
    const rank = order.findIndex((entry) => entry.index === index);
    const threshold = alpha / (m - rank);
    // Step-down: a rejection requires every earlier (smaller) hypothesis to
    // be rejected too, which the monotone adjusted value captures exactly.
    return (adjusted[index] as number) <= alpha && p <= threshold;
  });
  return { adjusted, rejected };
}

/** Minimum detectable effect for a paired design (two-sided alpha, power). */
export function minimumDetectableEffect(options: {
  sd: number;
  n: number;
  alpha?: number;
  power?: number;
}): number {
  const alpha = options.alpha ?? 0.05;
  const power = options.power ?? 0.8;
  assertUnitInterval(alpha, "alpha");
  assertUnitInterval(power, "power");
  if (!Number.isFinite(options.sd) || options.sd < 0) {
    throw new Error(`sd must be a non-negative number, got ${options.sd}`);
  }
  if (options.n <= 0) return Number.POSITIVE_INFINITY;
  return (
    ((normalQuantile(1 - alpha / 2) + normalQuantile(power)) * options.sd) / Math.sqrt(options.n)
  );
}

/** Achieved power of a paired design for a given standardized difference. */
export function achievedPower(options: {
  effect: number;
  sd: number;
  n: number;
  alpha?: number;
}): number {
  const alpha = options.alpha ?? 0.05;
  assertUnitInterval(alpha, "alpha");
  if (options.n <= 0 || options.sd <= 0) return 0;
  const critical = normalQuantile(1 - alpha / 2);
  const nonCentral = (Math.abs(options.effect) * Math.sqrt(options.n)) / options.sd;
  return Math.min(1, 1 - normalCdf(critical - nonCentral) + normalCdf(-critical - nonCentral));
}

import type { Lift } from "@shakedown-dev/schemas";

// Lift with an interval, in code (ADR 0042). Pass rates over a handful of runs
// are noisy: 3/5 against 1/5 looks like +40 points and is mostly luck. So a
// lift is reported with a 95% interval, and called reliable only when the
// whole interval is on one side of zero.

/** z for a two-sided 95% interval. */
const Z95 = 1.959963984540054;

/**
 * Wilson's score interval for a proportion `passed / n`. Unlike the textbook
 * p ± z·√(p(1−p)/n), it stays inside [0, 1] and doesn't collapse to a point
 * at 0/5 or 5/5, which is exactly where small experiments land.
 */
export function wilson(passed: number, n: number, z = Z95): { low: number; high: number } {
  if (n === 0) return { low: 0, high: 1 };
  const p = passed / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/**
 * The fix arm's pass rate minus the baseline's, with Newcombe's hybrid score
 * interval (method 10 in Newcombe, 1998): each rate's Wilson interval,
 * combined. Null when an arm has no runs to count.
 */
export function liftBetween(
  baseline: { passed: number; counted: number },
  fix: { passed: number; counted: number },
): Lift | null {
  if (baseline.counted === 0 || fix.counted === 0) return null;
  const p1 = baseline.passed / baseline.counted;
  const p2 = fix.passed / fix.counted;
  const w1 = wilson(baseline.passed, baseline.counted);
  const w2 = wilson(fix.passed, fix.counted);
  const lift = p2 - p1;
  const clamp = (x: number) => Math.min(1, Math.max(-1, x));
  return {
    baselineRate: p1,
    fixRate: p2,
    lift,
    low: clamp(lift - Math.sqrt((p2 - w2.low) ** 2 + (w1.high - p1) ** 2)),
    high: clamp(lift + Math.sqrt((w2.high - p2) ** 2 + (p1 - w1.low) ** 2)),
    confidence: 0.95,
  };
}

/** Improved or worse only when the whole interval is on one side of zero. */
export function outcomeOf(lift: Lift | null): "improved" | "worse" | "inconclusive" {
  if (lift === null) return "inconclusive";
  if (lift.low > 0) return "improved";
  if (lift.high < 0) return "worse";
  return "inconclusive";
}

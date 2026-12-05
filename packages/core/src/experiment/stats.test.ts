import { describe, expect, it } from "vitest";
import { liftBetween, outcomeOf, wilson } from "./stats.js";

// Reference values: Newcombe (1998), "Interval estimation for the difference
// between independent proportions", Statistics in Medicine 17, Table II,
// method 10: the rows with published values, including both edge cases
// (0 against 0, and n/n against 0). The paper's p1 − p2 is our fix − baseline.

describe("wilson", () => {
  it("stays inside 0 to 1 and doesn't collapse at 0 or n", () => {
    const none = wilson(0, 5);
    expect(none.low).toBe(0);
    expect(none.high).toBeCloseTo(0.4345, 4);
    const all = wilson(5, 5);
    expect(all.low).toBeCloseTo(0.5655, 4);
    expect(all.high).toBe(1);
    expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
  });
});

describe("liftBetween", () => {
  it.each([
    // [fix passed, fix n, baseline passed, baseline n, low, high]
    [56, 70, 48, 80, 0.0524, 0.3339],
    [9, 10, 3, 10, 0.1705, 0.809],
    [0, 10, 0, 20, -0.1611, 0.2775],
    [10, 10, 0, 20, 0.6791, 1],
  ])("matches Newcombe's method 10: %i/%i against %i/%i", (fp, fn, bp, bn, low, high) => {
    const lift = liftBetween({ passed: bp, counted: bn }, { passed: fp, counted: fn });
    expect(lift?.lift).toBeCloseTo(fp / fn - bp / bn, 10);
    expect(lift?.low).toBeCloseTo(low, 4);
    expect(lift?.high).toBeCloseTo(high, 4);
  });

  it("is null when an arm has nothing to count", () => {
    expect(liftBetween({ passed: 0, counted: 0 }, { passed: 3, counted: 5 })).toBeNull();
    expect(liftBetween({ passed: 1, counted: 5 }, { passed: 0, counted: 0 })).toBeNull();
  });
});

describe("outcomeOf", () => {
  const at = (bp: number, fp: number) =>
    outcomeOf(liftBetween({ passed: bp, counted: 5 }, { passed: fp, counted: 5 }));

  it("calls 5 repeats reliable only when the whole interval is on one side of 0", () => {
    expect(at(0, 5)).toBe("improved");
    expect(at(2, 5)).toBe("improved");
    expect(at(1, 4)).toBe("inconclusive"); // just: the interval starts at -0.0003
    expect(at(1, 3)).toBe("inconclusive"); // +40 points is mostly luck at n = 5
    expect(at(3, 3)).toBe("inconclusive");
    expect(at(5, 1)).toBe("worse");
    expect(outcomeOf(null)).toBe("inconclusive");
  });
});

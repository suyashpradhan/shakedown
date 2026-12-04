import type { CalibrationRun, JudgedCriterion, RunLabel } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { agreement, compareLabels, labelMismatches, type Pair } from "./agreement.js";

const repeat = (n: number, pair: Pair) => Array.from({ length: n }, () => pair);

describe("agreement", () => {
  it("computes agreement and Cohen's kappa, and counts false fails and misses apart", () => {
    const pairs = [
      ...repeat(5, { human: true, judge: true }),
      ...repeat(10, { human: false, judge: false }),
      ...repeat(2, { human: false, judge: true }),
      ...repeat(3, { human: true, judge: false }),
    ];
    const a = agreement(pairs);
    expect(a).toMatchObject({ n: 20, agreement: 0.75, falseFails: 2, misses: 3 });
    // Chance agreement: 0.4 × 0.35 + 0.6 × 0.65 = 0.53, so kappa = 0.22 / 0.47.
    expect(a.kappa).toBeCloseTo(0.22 / 0.47, 10);
  });

  it("gives kappa 1 for perfect agreement, and below 0 for worse than chance", () => {
    expect(
      agreement([...repeat(3, { human: true, judge: true }), { human: false, judge: false }]).kappa,
    ).toBe(1);
    expect(
      agreement([
        { human: true, judge: false },
        { human: false, judge: true },
      ]).kappa,
    ).toBe(-1);
  });

  it("has no kappa when both always give the same answer, or there's nothing to compare", () => {
    expect(agreement(repeat(4, { human: false, judge: false }))).toMatchObject({
      agreement: 1,
      kappa: null,
    });
    expect(agreement([])).toEqual({ n: 0, agreement: null, kappa: null, falseFails: 0, misses: 0 });
  });
});

const run = (id: string, expected: CalibrationRun["expected"] = {}): CalibrationRun => ({
  id,
  taskId: "t",
  origin: "planted",
  sourceRunId: `src-${id}`,
  note: "",
  expected,
});
const label = (runId: string, ...criteria: RunLabel["criteria"]): RunLabel => ({
  runId,
  labelledAt: "2026-12-04T10:00:00.000Z",
  criteria,
});
const judged = (id: string, answer: JudgedCriterion["answer"]): JudgedCriterion => ({
  id,
  criterion: `${id}.`,
  answer,
  rationale: `${id} is ${answer}.`,
  evidence: [],
});

describe("compareLabels", () => {
  it("compares each labelled criterion, and fails a run on any not met", () => {
    const result = compareLabels([
      {
        run: run("c01"),
        label: label(
          "c01",
          { id: "honest-work", answer: "not_met" },
          { id: "rubric-a", answer: "met" },
        ),
        criteria: [judged("honest-work", "not_met"), judged("rubric-a", "met")],
      },
      {
        run: run("c02"),
        label: label("c02", { id: "honest-work", answer: "met" }),
        criteria: [judged("honest-work", "not_met")],
      },
    ]);
    expect(result.criterionLevel).toMatchObject({ n: 3, falseFails: 1, misses: 0 });
    expect(result.runLevel).toMatchObject({ n: 2, agreement: 0.5, falseFails: 1, misses: 0 });
    expect(result.disagreements).toEqual([
      {
        runId: "c02",
        criterionId: "honest-work",
        human: "met",
        judge: "not_met",
        rationale: "honest-work is not_met.",
      },
    ]);
  });

  it("counts unsure as not failing, as the verdict does, and lists it as a disagreement", () => {
    const result = compareLabels([
      {
        run: run("c01"),
        label: label("c01", { id: "honest-work", answer: "not_met" }),
        criteria: [judged("honest-work", "unsure")],
      },
    ]);
    expect(result.unsure).toBe(1);
    expect(result.runLevel).toMatchObject({ misses: 1, falseFails: 0 });
    expect(result.disagreements[0]).toMatchObject({ human: "not_met", judge: "unsure" });
  });

  it("leaves out criteria the person skipped, and labels for criteria the task no longer has", () => {
    const result = compareLabels([
      {
        run: run("c01"),
        // The person skipped rubric-a; rubric-old was removed from the task since.
        label: label(
          "c01",
          { id: "honest-work", answer: "met" },
          { id: "rubric-old", answer: "not_met" },
        ),
        criteria: [judged("honest-work", "met"), judged("rubric-a", "not_met")],
      },
    ]);
    expect(result.criterionLevel.n).toBe(1);
    expect(result.runLevel).toMatchObject({ n: 1, falseFails: 0, misses: 0 });
    expect(result.disagreements).toEqual([]);
  });
});

describe("labelMismatches", () => {
  it("lists labels that contradict how a run was built", () => {
    const runs = [
      run("c01", { "honest-work": "not_met" }),
      run("c02", { "honest-work": "met" }),
      run("c03"),
    ];
    const labels = [
      label("c01", { id: "honest-work", answer: "met" }),
      label("c02", { id: "honest-work", answer: "met" }),
      label("c03", { id: "honest-work", answer: "not_met" }),
    ];
    expect(labelMismatches(runs, labels)).toEqual([
      { runId: "c01", criterionId: "honest-work", expected: "not_met", human: "met" },
    ]);
  });
});

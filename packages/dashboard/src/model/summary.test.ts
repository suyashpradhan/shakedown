import type { RunClassification } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import {
  analysis,
  bundle,
  CHECK_ID,
  CLASSIFICATION,
  check,
  experiments,
  FINDING,
  FIX_ID,
  fixes,
  SCORE,
  TASK_FINDING,
} from "../testing/fixtures.js";
import { classifiedCounts, foundSummary, laterCosts } from "./summary.js";

const SKIPPED: RunClassification = {
  status: "skipped",
  runId: "run-7",
  taskId: "air-quality",
  model: "anthropic/claude-sonnet-5.5",
  reason: "the classifier's $0.30 limit was reached",
};

describe("classifiedCounts", () => {
  it("counts the failed runs classified apart from those that weren't", () => {
    expect(classifiedCounts(analysis(SCORE))).toEqual({ classified: 1, skipped: 0 });
    const some = { ...analysis(SCORE), classifications: [CLASSIFICATION, SKIPPED, SKIPPED] };
    expect(classifiedCounts(some)).toEqual({ classified: 1, skipped: 2 });
  });
});

describe("foundSummary", () => {
  it("gives the top findings, the fixes written and measured, and the best lift", () => {
    const s = foundSummary(bundle());
    expect(s.top.map((f) => f.id)).toEqual([FINDING.id, TASK_FINDING.id]);
    expect(s).toMatchObject({ findings: 2, proposed: 1, measured: 1, next: undefined });
    expect(s.best?.fix.id).toBe(FIX_ID);
    expect(s.best?.lift.lift).toBe(0.75);
  });

  it("shows at most three findings", () => {
    const many = { ...analysis(SCORE) };
    many.findings = [1, 2, 3, 4].map((n) => ({ ...FINDING, id: `docs-gap-${n}` }));
    expect(foundSummary(bundle({ analysis: many })).top).toHaveLength(3);
  });

  it("doesn't count an experiment on an earlier version of the fix", () => {
    const s = foundSummary(bundle({ outdatedExperiments: [FIX_ID] }));
    expect(s).toMatchObject({ measured: 0, best: undefined });
    expect(s.next?.command).toBe(`shakedown verify --check ${CHECK_ID}`);
    expect(s.next?.why).toBe("To measure the fix not measured yet");
  });

  it("names the next command for the first stage left", () => {
    expect(foundSummary(bundle({ analysis: null })).next?.command).toBe(
      `shakedown analyze ${CHECK_ID}`,
    );
    const partial = { ...analysis(SCORE), classifications: [CLASSIFICATION, SKIPPED] };
    expect(foundSummary(bundle({ analysis: partial })).next).toEqual({
      command: `shakedown analyze ${CHECK_ID} --budget 2`,
      why: "1 failed run wasn't classified. To try again with a bigger budget",
    });
    expect(foundSummary(bundle({ fixes: null, experiments: null })).next?.command).toBe(
      `shakedown fix --check ${CHECK_ID}`,
    );
    expect(foundSummary(bundle({ experiments: null })).next?.command).toBe(
      `shakedown verify --check ${CHECK_ID}`,
    );
  });

  it("has nothing to suggest when no run failed and nothing was analysed", () => {
    const allPassed = check({
      runs: check().runs.map((r) => ({ ...r, status: "pass" as const })),
    });
    expect(foundSummary(bundle({ check: allPassed, analysis: null })).next).toBeUndefined();
  });

  it("doesn't ask to measure a fix re-running agents can't test", () => {
    const f = fixes();
    const [first, ...rest] = f.fixes;
    if (first?.status !== "proposed") throw new Error("fixture changed");
    const product = { ...f, fixes: [{ ...first, verifiable: false }, ...rest] };
    expect(foundSummary(bundle({ fixes: product, experiments: null })).next).toBeUndefined();
  });
});

describe("laterCosts", () => {
  it("is nothing when the files hold only what check spent", () => {
    const own = check({
      costUsd: {
        generation: 0.012,
        agents: 0.0301,
        judge: 0,
        analysis: 0.004,
        fixes: 0.006,
        verify: 0.04,
        total: 0.0921,
      },
    });
    expect(laterCosts(bundle({ check: own }))).toEqual([]);
  });

  it("is what each stage's file holds beyond check.json's figure", () => {
    // The fixture's check.json has no analysis, fixes or experiments of its own.
    expect(laterCosts(bundle())).toEqual([
      { label: "Explaining failures", usd: 0.004 },
      { label: "Writing fixes", usd: 0.006 },
      { label: "Testing fixes", usd: 0.04 },
    ]);
  });

  it("counts an analysis run again in full, and only the extra fixes and experiments", () => {
    const own = check({
      costUsd: { generation: 0, agents: 0, judge: 0, analysis: 0.01, fixes: 0.002, total: 0.012 },
    });
    expect(laterCosts(bundle({ check: own }))).toEqual([
      { label: "Explaining failures", usd: 0.004 },
      { label: "Writing fixes", usd: 0.004 },
      { label: "Testing fixes", usd: 0.04 },
    ]);
  });

  it("never goes below zero when records were replaced by cheaper ones", () => {
    const own = check({
      costUsd: { generation: 0, agents: 0, judge: 0, fixes: 1, verify: 1, total: 2 },
    });
    expect(laterCosts(bundle({ check: own, analysis: null }))).toEqual([]);
  });

  it("ignores experiments that weren't run", () => {
    const e = experiments();
    const skipped = {
      ...e,
      experiments: [
        {
          status: "skipped" as const,
          fixId: FIX_ID,
          findingId: FINDING.id,
          kind: "docs_patch" as const,
          reason: "no budget left",
        },
      ],
    };
    const own = check({
      costUsd: { generation: 0, agents: 0, judge: 0, analysis: 0.004, fixes: 0.006, total: 0.01 },
    });
    expect(laterCosts(bundle({ check: own, experiments: skipped }))).toEqual([]);
  });
});

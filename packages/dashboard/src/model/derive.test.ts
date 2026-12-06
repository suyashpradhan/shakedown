import { ReportBundleSchema, ReportListingSchema } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { analysis, bundle, CHECK_ID, check, listing } from "../testing/fixtures.js";
import {
  checkDurationMs,
  costLines,
  modelRows,
  newestReadable,
  siteTrend,
  taskRows,
} from "./derive.js";
import { duration, percent, site, usd } from "./format.js";

describe("the test fixtures", () => {
  it("are what shakedown view serves", () => {
    expect(() => ReportBundleSchema.parse(bundle())).not.toThrow();
    for (const l of listing()) expect(() => ReportListingSchema.parse(l)).not.toThrow();
  });
});

describe("modelRows", () => {
  it("counts each model's runs, leaving infrastructure errors out of the rate, as the CLI does", () => {
    expect(modelRows(bundle())).toEqual([
      {
        model: "openrouter/anthropic/claude-haiku-5.5",
        runs: 4,
        pass: 3,
        fail: 1,
        incomplete: 0,
        error: 0,
        passRate: 0.75,
        score: 75,
      },
      {
        model: "openrouter/openai/gpt-4.1-nano",
        runs: 4,
        pass: 1,
        fail: 2,
        incomplete: 0,
        error: 1,
        passRate: 1 / 3,
        score: 33,
      },
    ]);
  });

  it("has no score before analysis, and no rate when every run errored", () => {
    const allErrors = check({
      runs: check().runs.map((r) => ({ ...r, status: "error" as const })),
    });
    const rows = modelRows(bundle({ check: allErrors, analysis: null }));
    expect(rows.map((r) => [r.passRate, r.score])).toEqual([
      [null, null],
      [null, null],
    ]);
  });
});

describe("taskRows", () => {
  it("keeps the check's order and joins each task's manifest and score", () => {
    const rows = taskRows(bundle());
    expect(
      rows.map((r) => [r.taskId, r.difficulty, r.score, r.task?.prompt !== undefined]),
    ).toEqual([
      ["hourly-forecast", "easy", 69, true],
      ["air-quality", "easy", 33, true],
    ]);
  });

  it("still lists a task whose files couldn't be read", () => {
    const rows = taskRows(bundle({ tasks: [] }));
    expect(rows).toHaveLength(2);
    expect(rows[0]?.task).toBeUndefined();
    expect(rows[0]?.passRate).toBe(0.75);
  });
});

describe("siteTrend", () => {
  it("shows earlier checks of the same site, oldest first, ending with this one", () => {
    expect(siteTrend(listing(), bundle()).map((p) => [p.checkId, p.score, p.passRate])).toEqual([
      // Another page on the same host counts: it's the same product.
      ["20261203-120000-open-meteo-com-0002", null, 0.25],
      [CHECK_ID, 54, 4 / 7],
    ]);
  });
});

describe("costLines", () => {
  it("lists the stages that ran, and the judge only when it was on", () => {
    expect(costLines(check()).map((c) => c.label)).toEqual(["Writing tasks", "Agents"]);
    const full = check({
      judge: true,
      costUsd: {
        generation: 0,
        agents: 1,
        judge: 0.1,
        analysis: 0.2,
        fixes: 0.3,
        verify: 0.4,
        total: 2,
      },
    });
    expect(costLines(full).map((c) => c.label)).toEqual([
      "Writing tasks",
      "Agents",
      "Judge",
      "Explaining failures",
      "Writing fixes",
      "Testing fixes",
    ]);
  });
});

describe("the rest", () => {
  it("times the check, and picks the newest readable one", () => {
    expect(checkDurationMs(check())).toBe(65_000);
    expect(newestReadable(listing())?.checkId).toBe("20261205-090000-open-meteo-com-later");
    expect(newestReadable([{ checkId: "x", problem: "damaged" }])).toBeUndefined();
    expect(analysis(undefined)).not.toHaveProperty("score");
  });

  it("formats numbers, and shows a dash for a missing one", () => {
    expect([percent(2 / 3), percent(null), percent(0)]).toEqual(["67%", "—", "0%"]);
    expect([usd(0.0101), usd(12.5), usd(undefined)]).toEqual(["$0.0101", "$12.50", "—"]);
    expect([duration(48_000), duration(65_000), duration(3_725_000), duration(Number.NaN)]).toEqual(
      ["48s", "1m 05s", "1h 02m", "—"],
    );
    expect(site("https://open-meteo.com/en/docs/")).toBe("open-meteo.com/en/docs");
  });
});

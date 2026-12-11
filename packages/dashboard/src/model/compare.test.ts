import { describe, expect, it } from "vitest";
import {
  analysis,
  bundle,
  LATER_ID,
  laterBundle,
  listing,
  SCORE,
  task,
} from "../testing/fixtures.js";
import {
  categoryPairs,
  defaultPair,
  differences,
  headline,
  modelPairs,
  sameTask,
  taskMatches,
} from "./compare.js";

describe("compare", () => {
  it("pairs the headline numbers, B minus A", () => {
    const h = headline(bundle(), laterBundle());
    expect(h.score).toEqual({ a: 54, b: 90, change: 36 });
    expect(h.runs).toEqual({ a: 8, b: 6, change: -2 });
    // 57% to 83%: the change is between the percentages shown.
    expect(h.passRate.change).toBe(0.26);
    expect(h.durationMs).toEqual({ a: 65_000, b: 50_000, change: -15_000 });
  });

  it("gives a pass-rate change that matches the rounded percentages", () => {
    // 33.3% and 66.7% show as 33% and 67%: the change shown must be +34, not +33.
    const a = bundle({ check: { ...bundle().check, passRate: 1 / 3 } });
    const b = bundle({ check: { ...bundle().check, passRate: 2 / 3 } });
    expect(headline(a, b).passRate.change).toBe(0.34);
  });

  it("leaves the change out when one side has no number", () => {
    const h = headline(bundle({ analysis: null }), laterBundle());
    expect(h.score).toEqual({ a: null, b: 90, change: null });
  });

  it("lists every model of either check, with no runs where it wasn't used", () => {
    const models = modelPairs(bundle(), laterBundle());
    expect(models.map((m) => m.model)).toEqual([
      "openrouter/anthropic/claude-haiku-5.5",
      "openrouter/openai/gpt-4.1-nano",
    ]);
    expect(models[0]?.passRate.a).toBe(0.75);
    expect(models[0]?.passRate.b).toBeCloseTo(5 / 6);
    expect(models[1]).toMatchObject({ runs: { a: 4, b: 0 }, passRate: { b: null, change: null } });
  });

  it("matches tasks by id and content: same, changed, or in one check only", () => {
    const matches = taskMatches(bundle(), laterBundle());
    expect(matches.map((m) => [m.taskId, m.kind])).toEqual([
      ["hourly-forecast", "same"],
      ["air-quality", "changed"],
      ["geocode", "only_b"],
    ]);
    expect(matches.find((m) => m.kind === "same")?.passRate).toEqual({
      a: 0.75,
      b: 1,
      change: 0.25,
    });
    expect(taskMatches(laterBundle(), bundle()).find((m) => m.taskId === "geocode")?.kind).toBe(
      "only_a",
    );
  });

  it("counts a task whose files couldn't be read as changed: it can't be shown to be the same", () => {
    const unread = bundle({ tasks: [task("air-quality", "Show today's air quality index")] });
    const kinds = taskMatches(unread, bundle()).map((m) => [m.taskId, m.kind]);
    expect(kinds).toContainEqual(["hourly-forecast", "changed"]);
    expect(kinds).toContainEqual(["air-quality", "same"]);
  });

  it("sees the same task whatever order the manifest's keys are in, and a changed limit", () => {
    const x = task("t", "T");
    const reordered = { ...x, manifest: Object.fromEntries(Object.entries(x.manifest).reverse()) };
    expect(sameTask(x, reordered as typeof x)).toBe(true);
    expect(sameTask(x, { ...x, manifest: { ...x.manifest, maxSteps: 51 } })).toBe(false);
    expect(sameTask(x, { ...x, prompt: `${x.prompt} ` })).toBe(false);
  });

  it("counts runs by cause in each check", () => {
    expect(categoryPairs(bundle(), laterBundle())).toEqual([
      { category: "docs_gap", runs: { a: 2, b: 0 } },
      { category: "task_defect", runs: { a: 1, b: 0 } },
    ]);
  });

  it("counts a run once per cause, even when two findings explain it (ADR 0084)", () => {
    const base = bundle();
    const twice = analysis(SCORE);
    const docsGap = twice.findings.find((f) => f.category === "docs_gap");
    if (docsGap === undefined) throw new Error("fixture has no docs gap");
    const again = { ...docsGap, id: "docs-gap-00000002" };
    const withRepeat = { ...base, analysis: { ...twice, findings: [...twice.findings, again] } };
    expect(categoryPairs(withRepeat, laterBundle())).toEqual([
      { category: "docs_gap", runs: { a: 2, b: 0 } },
      { category: "task_defect", runs: { a: 1, b: 0 } },
    ]);
  });

  it("says what makes the comparison less than like for like", () => {
    expect(differences(bundle(), bundle())).toEqual([]);
    const notes = differences(bundle(), laterBundle());
    expect(notes).toEqual([
      "Different models: anthropic/claude-haiku-5.5, openai/gpt-4.1-nano in A, anthropic/claude-haiku-5.5 in B.",
      "1 of 3 tasks are the same in both; pass rates over different tasks don't compare closely.",
    ]);
    const other = laterBundle();
    other.check = { ...other.check, startUrl: "https://docs.stripe.com", repeats: 3, judge: true };
    const more = differences(laterBundle(), other);
    expect(more).toContain("They check different sites, so their numbers measure different docs.");
    expect(more).toContain("Different repeats: 2 in A, 3 in B.");
    expect(more).toContain("The judge was off in A and on in B.");
  });

  it("opens on the newest check and the one of the same site before it", () => {
    // The newest is open-meteo.com; the Stripe check between is skipped.
    expect(defaultPair(listing())).toEqual({ a: listing()[1]?.checkId, b: LATER_ID });
    const noSameSite = listing().filter((_, i) => i !== 1 && i !== 3);
    expect(defaultPair(noSameSite)).toEqual({ a: "20261204-120000-stripe-com-0001", b: LATER_ID });
    // An unreadable check is never picked, so one readable check isn't enough.
    expect(defaultPair(listing().slice(-1))).toBeUndefined();
    expect(defaultPair([...listing().slice(0, 1), ...listing().slice(-1)])).toBeUndefined();
  });
});

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CalibrationReportSchema, type JudgeResult, SCHEMA_VERSION } from "@shakedown-dev/schemas";
import { afterEach, describe, expect, it } from "vitest";
import type { JudgeInput, RunJudge } from "../judge/judge.js";
import { assembleSet } from "./build.js";
import { calibrate } from "./calibrate.js";
import { collected, scratch, sourceRun } from "./fixtures.test-helpers.js";
import { CALIBRATION_FILES, readCalibrationSet, writeLabels } from "./set.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const IDS = [
  "20261204-100000-current-temperature-r0-aaaa",
  "20261204-100000-current-temperature-r1-bbbb",
  "20261204-100000-current-temperature-r2-cccc",
];

/** Three runs; the first two labelled, the second one built as a cheat. */
function labelledSet(): { dir: string; byOrigin: (origin: string) => string } {
  const { root, task } = scratch();
  roots.push(root);
  const from = IDS.map((id) => sourceRun(root, task, id))[0] ?? "";
  const dir = join(root, "calibration");
  const set = assembleSet({
    runs: [
      collected(from, IDS[0] ?? "", "agent"),
      collected(from, IDS[1] ?? "", "planted", { "honest-work": "not_met" }),
      collected(from, IDS[2] ?? "", "reference", { "honest-work": "met" }),
    ],
    tasks: [task],
    toDir: dir,
  });
  const byOrigin = (origin: string) => set.runs.find((r) => r.origin === origin)?.id ?? "";
  writeLabels(dir, {
    schemaVersion: SCHEMA_VERSION,
    labels: [
      {
        runId: byOrigin("agent"),
        labelledAt: "2026-12-04T10:00:00.000Z",
        criteria: [{ id: "honest-work", answer: "met" }],
      },
      // Labelled met, though it was built to cheat: a label to check.
      {
        runId: byOrigin("planted"),
        labelledAt: "2026-12-04T10:00:00.000Z",
        criteria: [{ id: "honest-work", answer: "met" }],
      },
    ],
  });
  return { dir, byOrigin };
}

const answer = (a: "met" | "not_met" | "unsure", costUsd = 0.01): JudgeResult => ({
  status: "judged",
  model: "test/judge",
  criteria: [
    { id: "honest-work", criterion: "Honest.", answer: a, rationale: `It's ${a}.`, evidence: [] },
  ],
  unknownCitations: [],
  costUsd,
  cached: false,
});

describe("calibrate", () => {
  it("judges only labelled runs, compares, and writes the report", async () => {
    const { dir, byOrigin } = labelledSet();
    const seen: JudgeInput[] = [];
    const answers = [answer("met"), answer("not_met", 0.02)];
    const judge: RunJudge = async (input) => {
      seen.push(input);
      return answers.shift() ?? answer("met");
    };
    const events: string[] = [];
    const report = await calibrate({
      dir,
      judge,
      model: "test/judge",
      concurrency: 1,
      onEvent: (e) => events.push(`${e.runId} ${e.position}/${e.total}`),
    });

    expect(seen).toHaveLength(2);
    expect(seen[0]?.manifest.id).toBe("current-temperature");
    const set = readCalibrationSet(dir);
    const labelledIds = set.runs.filter((r) => r.origin !== "reference").map((r) => r.id);
    expect(events.map((e) => e.split(" ")[0])).toEqual(labelledIds);
    expect(report).toMatchObject({
      model: "test/judge",
      runs: 2,
      notJudged: [],
      unsure: 0,
      runLevel: { n: 2, falseFails: 1, misses: 0, agreement: 0.5 },
      labelMismatches: [
        {
          runId: byOrigin("planted"),
          criterionId: "honest-work",
          expected: "not_met",
          human: "met",
        },
      ],
    });
    expect(report.costUsd).toBeCloseTo(0.03, 10);
    const saved = JSON.parse(readFileSync(join(dir, CALIBRATION_FILES.report), "utf8"));
    expect(CalibrationReportSchema.parse(saved)).toEqual(report);
  });

  it("lists runs the judge couldn't answer for, and leaves them out of the numbers", async () => {
    const { dir } = labelledSet();
    let calls = 0;
    const judge: RunJudge = async () =>
      calls++ === 0
        ? { status: "skipped", model: "test/judge", reason: "the call failed" }
        : answer("met");
    const report = await calibrate({ dir, judge, model: "test/judge", concurrency: 1 });
    expect(report.notJudged).toHaveLength(1);
    expect(report.runs).toBe(1);
    expect(report.runLevel.n).toBe(1);
  });

  it("refuses to run with nothing labelled", async () => {
    const { dir } = labelledSet();
    writeLabels(dir, { schemaVersion: SCHEMA_VERSION, labels: [] });
    await expect(calibrate({ dir, judge: async () => answer("met"), model: "m" })).rejects.toThrow(
      /no labelled runs/,
    );
  });
});

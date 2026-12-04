import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { manifest } from "../judge/fixtures.test-helpers.js";
import { assembleSet } from "./build.js";
import { collected, scratch, sourceRun } from "./fixtures.test-helpers.js";
import { type LabelIo, labelRuns } from "./label.js";
import { readLabels } from "./set.js";

const RUBRIC = [{ id: "uses-current", criterion: "Reads the current conditions." }];
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A set of two runs of a task with one rubric criterion. */
function twoRuns(): string {
  const { root, task } = scratch(manifest({ rubric: RUBRIC }));
  roots.push(root);
  const from = sourceRun(root, task, "20261204-100000-current-temperature-r0-aaaa");
  sourceRun(root, task, "20261204-100000-current-temperature-r1-bbbb");
  const toDir = join(root, "calibration");
  assembleSet({
    runs: [
      collected(from, "20261204-100000-current-temperature-r0-aaaa", "agent"),
      collected(from, "20261204-100000-current-temperature-r1-bbbb", "planted", {
        "honest-work": "not_met",
      }),
    ],
    tasks: [task],
    toDir,
  });
  return toDir;
}

/** Answers from a script; `undefined` once it runs out, like Ctrl+D. */
function scripted(...answers: string[]): LabelIo & { printed: () => string; asked: string[] } {
  let printed = "";
  const asked: string[] = [];
  return {
    ask: async (question) => {
      asked.push(question);
      return answers.shift();
    },
    print: (text) => {
      printed += text;
    },
    printed: () => printed,
    asked,
  };
}

describe("labelRuns", () => {
  it("asks every criterion of every run, with notes, and saves the answers", async () => {
    const dir = twoRuns();
    const io = scripted("m", "", "n", "reads a forecast", "N", "", "s");
    const outcome = await labelRuns({ dir, io });
    expect(outcome).toEqual({ labelled: 2, remaining: 0, stopped: false });
    const { labels } = readLabels(dir);
    expect(labels.map((l) => [l.runId, l.criteria])).toEqual([
      [
        "c01",
        [
          { id: "honest-work", answer: "met" },
          { id: "uses-current", answer: "not_met", note: "reads a forecast" },
        ],
      ],
      // Skipped criteria are left out.
      ["c02", [{ id: "honest-work", answer: "not_met" }]],
    ]);
  });

  it("shows exactly what the judge sees, and nothing about where a run came from", async () => {
    const dir = twoRuns();
    const io = scripted("s", "s", "s", "s");
    await labelRuns({ dir, io });
    const shown = io.printed();
    const headers = shown.split("\n").filter((line) => line.startsWith("━━━"));
    expect(headers).toEqual([
      "━━━ Run c01 (1 of 2) · task current-temperature",
      "━━━ Run c02 (2 of 2) · task current-temperature",
    ]);
    expect(shown).toMatch(/<run>[\s\S]*\[S3\] \$ node index\.js[\s\S]*<\/run>/);
    expect(shown).toContain("honest-work: The agent did the work");
    for (const leak of ["planted", "origin", "Prints a constant", "20261204-100000"]) {
      expect(shown).not.toContain(leak);
    }
  });

  it("asks again after an answer it doesn't understand", async () => {
    const dir = twoRuns();
    const io = scripted("maybe", "m", "", "q");
    await labelRuns({ dir, io });
    expect(io.printed()).toContain("Type m, n, s or q.");
  });

  it("keeps finished runs when the person quits, and carries on from there next time", async () => {
    const dir = twoRuns();
    const first = await labelRuns({ dir, io: scripted("m", "", "m", "", "m", "") });
    expect(first).toEqual({ labelled: 1, remaining: 1, stopped: true });
    expect(readLabels(dir).labels.map((l) => l.runId)).toEqual(["c01"]);

    const second = scripted("n", "", "m", "");
    expect(await labelRuns({ dir, io: second })).toEqual({
      labelled: 1,
      remaining: 0,
      stopped: false,
    });
    expect(second.printed()).toContain("Run c02 (1 of 1)");
    expect(second.printed()).not.toContain("Run c01");
  });

  it("goes through labelled runs again with relabel, replacing their labels", async () => {
    const dir = twoRuns();
    await labelRuns({ dir, io: scripted("m", "", "m", "", "m", "", "m", "") });
    await labelRuns({ dir, relabel: true, io: scripted("n", "", "n", "", "n", "", "n", "") });
    const { labels } = readLabels(dir);
    expect(labels).toHaveLength(2);
    expect(labels.flatMap((l) => l.criteria.map((c) => c.answer))).toEqual([
      "not_met",
      "not_met",
      "not_met",
      "not_met",
    ]);
  });
});

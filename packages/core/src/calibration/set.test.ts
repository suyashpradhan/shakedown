import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CalibrationSetSchema } from "@shakedown-dev/schemas";
import { afterEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../hash.js";
import { RUN_FILES } from "../run-store.js";
import { assembleSet } from "./build.js";
import { collected, PROMPT, scratch, sourceRun } from "./fixtures.test-helpers.js";
import { CALIBRATION_FILES, calibrationTask, judgeInputFor, readCalibrationSet } from "./set.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function built() {
  const { root, task } = scratch();
  roots.push(root);
  const ids = [
    "20261204-100000-current-temperature-r0-aaaa",
    "20261204-100000-current-temperature-r1-bbbb",
    "20261204-100000-current-temperature-r0-cccc",
  ];
  const from = ids.map((id) => sourceRun(root, task, id))[0] ?? "";
  const toDir = join(root, "calibration");
  const runs = [
    collected(from, ids[0] ?? "", "agent"),
    collected(from, ids[1] ?? "", "reference", { "honest-work": "met" }),
    collected(from, ids[2] ?? "", "planted", { "honest-work": "not_met" }),
  ];
  const set = assembleSet({
    // Handed over in reverse hash order, so keeping the input order would show.
    runs: runs.sort((a, b) => sha256Hex(b.runId).localeCompare(sha256Hex(a.runId))),
    tasks: [task],
    toDir,
  });
  return { root, task, toDir, set, ids };
}

describe("assembleSet", () => {
  it("copies each run under an opaque id, in an order unrelated to its origin", () => {
    const { toDir, set, ids } = built();
    expect(set.runs.map((r) => r.id)).toEqual(["c01", "c02", "c03"]);
    expect(new Set(set.runs.map((r) => r.sourceRunId))).toEqual(new Set(ids));
    const byHash = [...ids].sort((a, b) => sha256Hex(a).localeCompare(sha256Hex(b)));
    expect(set.runs.map((r) => r.sourceRunId)).toEqual(byHash);
    // The order is by a hash of the run id, so it's stable across builds.
    expect(built().set.runs.map((r) => r.sourceRunId)).toEqual(set.runs.map((r) => r.sourceRunId));
    expect(readCalibrationSet(toDir)).toEqual(CalibrationSetSchema.parse(set));
    const planted = set.runs.find((r) => r.origin === "planted");
    expect(planted).toMatchObject({
      note: "Prints a constant.",
      expected: { "honest-work": "not_met" },
    });
  });

  it("keeps what the judge reads, and leaves bodies, headers, lockfiles and raw output behind", () => {
    const { toDir } = built();
    const dir = join(toDir, "runs", "c01");
    expect(existsSync(join(dir, RUN_FILES.agentRaw))).toBe(false);
    for (const file of [RUN_FILES.meta, RUN_FILES.trajectory, RUN_FILES.verdict, RUN_FILES.diff]) {
      expect(existsSync(join(dir, file))).toBe(true);
    }
    const http = readFileSync(join(dir, RUN_FILES.http), "utf8");
    expect(http).not.toContain("acct_private");
    expect(http).not.toContain("3.2"); // the response body
    expect(http).not.toContain("q=1"); // the request body
    expect(JSON.parse(http)).toMatchObject({
      request: { method: "GET", host: "api.open-meteo.test", headers: {} },
      response: { status: 200, headers: {} },
    });
    const diff = readFileSync(join(dir, RUN_FILES.diff), "utf8");
    expect(diff).not.toContain("package-lock.json");
    expect(diff).toContain("+++ b/index.js");
  });

  it("keeps the tasks as they were, and the judge's input can be rebuilt from the set", () => {
    const { toDir, task } = built();
    const kept = calibrationTask(toDir, "current-temperature");
    expect(kept.manifest).toEqual(task.manifest);
    const input = judgeInputFor(toDir, "c02", kept);
    expect(input.prompt).toBe(PROMPT);
    expect(input.steps.map((s) => s.kind)).toEqual([
      "message",
      "reasoning",
      "file_edit",
      "shell",
      "message",
    ]);
    expect(input.http.map((h) => h.request.host)).toEqual(["api.open-meteo.test"]);
    expect(input.results.map((r) => r.checkId)).toEqual(["prints-temperature"]);
  });

  it("refuses to write over an existing set: its labels wouldn't match", () => {
    const { toDir, task, root } = built();
    expect(() => assembleSet({ runs: [], tasks: [task], toDir })).toThrow(
      /already holds a calibration set/,
    );
    expect(existsSync(join(root, "calibration", CALIBRATION_FILES.set))).toBe(true);
  });

  it("says where to start when there's no set", () => {
    expect(() => readCalibrationSet("/nowhere")).toThrow(/no calibration set at \/nowhere/);
  });
});

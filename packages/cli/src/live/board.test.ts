import type { FinishedRun, PlannedRun, RunEvent, VerdictStatus } from "@shakedown-dev/core";
import { describe, expect, it } from "vitest";
import { LiveBoard } from "./board.js";

/** Only the fields the board reads. */
function planned(id: string, arm?: "baseline" | "fix"): PlannedRun {
  return {
    task: { manifest: { id } },
    agent: "opencode",
    model: { provider: "openrouter", id: "test/model" },
    repeatIndex: 0,
    ...(arm === undefined ? {} : { arm: { experiment: { id: "exp", fixId: "fix-1", arm } } }),
  } as unknown as PlannedRun;
}

const started = (runs: readonly PlannedRun[], position: number): RunEvent => ({
  type: "started",
  runId: `r${position}`,
  run: runs[position - 1] as PlannedRun,
  position,
  total: runs.length,
});

const finished = (
  runs: readonly PlannedRun[],
  position: number,
  status: VerdictStatus,
  costUsd = 0.01,
): RunEvent => ({
  type: "finished",
  position,
  total: runs.length,
  runId: `r${position}`,
  run: runs[position - 1] as PlannedRun,
  exitReason: "completed",
  verdict: { status, reasons: [] } as unknown as FinishedRun["verdict"],
  costUsd,
  judgeCostUsd: 0.002,
  durationMs: 1000,
});

describe("LiveBoard", () => {
  const runs = [planned("weather"), planned("weather"), planned("weather"), planned("air")];

  it("shows a row per task and a mark per run, all waiting at first", () => {
    const board = new LiveBoard(runs, 0);
    expect(board.lines(0, false)).toEqual([
      "Running agents · 2 tasks · 4 runs",
      "  weather  ···",
      "  air      ·",
      "0 of 4 runs done · 0s · $0.0000",
    ]);
  });

  it("turns marks into results, shows what the newest running agent did, and adds up cost as it goes", () => {
    const board = new LiveBoard(runs, 0);
    board.apply(started(runs, 1));
    board.apply(started(runs, 2));
    board.apply({
      type: "progress",
      runId: "r1",
      modelCalls: 2,
      costUsd: 0.03,
      activity: "fetch https://docs",
    });
    board.apply({
      type: "progress",
      runId: "r2",
      modelCalls: 1,
      costUsd: 0.01,
      activity: "$ curl api",
    });
    expect(board.lines(65_000, false)).toEqual([
      "Running agents · 2 tasks · 4 runs",
      "  weather  ●●·  $ curl api",
      "  air      ·",
      "0 of 4 runs done · 2 running · 1m 05s · $0.0400",
    ]);

    board.apply(finished(runs, 2, "pass", 0.02));
    board.apply({ type: "judging", runId: "r1" });
    board.apply(started(runs, 4));
    expect(board.lines(70_000, false)).toEqual([
      "Running agents · 2 tasks · 4 runs",
      "  weather  ◐✓·  the judge is reading the run",
      "  air      ●  starting",
      "1 of 4 runs done · 2 running · 1m 10s · $0.0520",
    ]);

    board.apply(finished(runs, 1, "fail"));
    board.apply(finished(runs, 4, "error"));
    board.apply(started(runs, 3));
    board.apply(finished(runs, 3, "incomplete"));
    expect(board.lines(80_000, false).slice(1)).toEqual([
      "  weather  ✗✓!",
      "  air      ?",
      "4 of 4 runs done · 1m 20s · $0.0580",
    ]);
  });

  it("gives an experiment's arms a row each, and says which fix it measures", () => {
    const arms = [planned("weather", "baseline"), planned("weather", "fix")];
    const lines = new LiveBoard(arms, 0).lines(0, false);
    expect(lines.slice(0, 3)).toEqual([
      "Measuring fix-1: its tasks as read and with the fix · 1 task · 2 runs",
      "  weather · baseline  ·",
      "  weather · fix       ·",
    ]);
  });

  it("ignores runs it doesn't know, and cuts long task names", () => {
    const long = [planned("a-very-long-task-name-that-goes-on-and-on-and-on")];
    const board = new LiveBoard(long, 0);
    board.apply({ type: "progress", runId: "nope", modelCalls: 1, costUsd: 9 });
    board.apply(started(long, 5));
    expect(board.lines(0, false)[1]).toBe("  a-very-long-task-name-that-goes-on-and-…  ·");
    expect(board.lines(0, false)[2]).toBe("0 of 1 run done · 0s · $0.0000");
  });

  it("colors results only when asked", () => {
    const board = new LiveBoard(runs, 0);
    board.apply(started(runs, 1));
    board.apply(finished(runs, 1, "fail"));
    expect(board.lines(0, false).join("\n")).not.toContain("\u001b[");
    expect(board.lines(0, true)[1]).toContain("\u001b[31m✗");
  });
});

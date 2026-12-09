import type { RunClassification, RunSummary } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import { guessedFirst, shakedownScore, WORKED_AROUND_PASS_CREDIT } from "./score.js";

let n = 0;
function run(
  taskId: string,
  status: RunSummary["status"],
  http: Partial<RunSummary["http"]> = {},
  model = "test/model-a",
): RunSummary {
  n += 1;
  return {
    runId: `20261205-120000-${taskId}-r${n}-aaaa`,
    taskId,
    model,
    repeatIndex: 0,
    status,
    costUsd: 0.01,
    counts: {
      steps: 3,
      toolCalls: 2,
      shellCommands: 1,
      failedCommands: 0,
      toolErrors: 0,
      fileEdits: 1,
    },
    checks: { total: 2, failed: [], onlyProcessFailed: false },
    http: { requests: 2, failed: 0, blocked: 0, failedBeforeFirstHit: 0, ...http },
    docs: { pagesRead: 1, llmsTxt: false, openApi: false },
    events: [],
    omittedEvents: 0,
  };
}

function blame(
  summary: RunSummary,
  category: "task_defect" | "environment" | "docs_gap",
): RunClassification {
  return {
    status: "classified",
    runId: summary.runId,
    taskId: summary.taskId,
    category,
    confidence: "high",
    source: "rule",
    rule: "test",
    rootCause: "…",
    explanation: "…",
    evidence: [],
    unknownCitations: [],
    costUsd: 0,
    cached: false,
  };
}

describe("guessedFirst", () => {
  it("uses failed requests before the first accepted one when the task checks a request", () => {
    expect(guessedFirst(run("t", "pass", { failedBeforeFirstHit: 2 }))).toBe(true);
    expect(guessedFirst(run("t", "pass", { failedBeforeFirstHit: 0, failed: 3 }))).toBe(false);
  });

  it("doesn't count requests the sandbox blocked before the first accepted one", () => {
    // Googling and trying the product's website: blocked, so not the product's answer.
    const googled = { failedBeforeFirstHit: 3, blockedBeforeFirstHit: 3, failed: 3, blocked: 3 };
    expect(guessedFirst(run("t", "pass", googled))).toBe(false);
    expect(guessedFirst(run("t", "pass", { ...googled, failedBeforeFirstHit: 4, failed: 4 }))).toBe(
      true,
    );
  });

  it("otherwise uses failed requests that the sandbox didn't block", () => {
    expect(
      guessedFirst(run("t", "pass", { failedBeforeFirstHit: null, failed: 2, blocked: 2 })),
    ).toBe(false);
    expect(
      guessedFirst(run("t", "pass", { failedBeforeFirstHit: null, failed: 3, blocked: 2 })),
    ).toBe(true);
  });
});

describe("shakedownScore", () => {
  it("averages each task's pass rate, so a task with more runs weighs no more", () => {
    // a: 1 of 1 passes. b: 1 of 4. Per run that's 40; per task, (100 + 25) / 2.
    const score = shakedownScore(
      [
        run("a", "pass"),
        run("b", "pass"),
        run("b", "fail"),
        run("b", "fail"),
        run("b", "incomplete"),
      ],
      [],
    );
    expect(score).toMatchObject({ value: 63, counted: 5, passed: 2, guessed: 0, unclassified: 3 });
    expect(score?.tasks).toEqual([
      { taskId: "a", value: 100, counted: 1 },
      { taskId: "b", value: 25, counted: 4 },
    ]);
  });

  it("counts a pass that needed wrong requests first as three quarters", () => {
    const score = shakedownScore(
      [run("a", "pass", { failedBeforeFirstHit: 1 }), run("a", "pass")],
      [],
    );
    expect(score).toMatchObject({ value: 88, passed: 2, guessed: 1 });
  });

  it("leaves out errors and failures blamed on the task or the sandbox, and says how many", () => {
    const defect = run("a", "fail");
    const sandbox = run("a", "incomplete");
    const docs = run("a", "fail");
    const score = shakedownScore(
      [run("a", "pass"), run("a", "error"), defect, sandbox, docs],
      [blame(defect, "task_defect"), blame(sandbox, "environment"), blame(docs, "docs_gap")],
    );
    expect(score).toMatchObject({
      value: 50,
      counted: 2,
      leftOut: { errors: 1, taskDefect: 1, environment: 1 },
      unclassified: 0,
    });
  });

  it("counts a failed run nothing classified, and says so", () => {
    const failed = run("a", "fail");
    const skipped: RunClassification = {
      status: "skipped",
      runId: failed.runId,
      taskId: "a",
      model: "test/classifier",
      reason: "the spend limit was reached",
    };
    expect(shakedownScore([run("a", "pass"), failed], [skipped])).toMatchObject({
      value: 50,
      counted: 2,
      unclassified: 1,
    });
  });

  it("scores each model on its own runs", () => {
    const score = shakedownScore(
      [
        run("a", "pass", {}, "test/big"),
        run("a", "fail", {}, "test/small"),
        run("b", "pass", {}, "test/small"),
      ],
      [],
    );
    expect(score?.value).toBe(75);
    expect(score?.models).toEqual([
      { model: "test/big", value: 100, counted: 1 },
      { model: "test/small", value: 50, counted: 2 },
    ]);
  });

  it("is null when no run can be counted", () => {
    expect(shakedownScore([], [])).toBeNull();
    const defect = run("a", "fail");
    expect(shakedownScore([run("a", "error"), defect], [blame(defect, "task_defect")])).toBeNull();
  });
});

describe("shakedownScore: passes that worked around wrong docs (ADR 0078)", () => {
  const worked = (s: RunSummary): RunSummary => ({
    ...s,
    workedAround: {
      quote: "The docs differ from the code.",
      sourceFile: "node_modules/x",
      step: 3,
    },
  });

  it("counts them half, ahead of a guess, and says how many", () => {
    expect(WORKED_AROUND_PASS_CREDIT).toBe(0.5);
    const score = shakedownScore(
      [worked(run("t", "pass", { failedBeforeFirstHit: 2 })), run("t", "pass")],
      [],
    );
    expect(score).toMatchObject({ value: 75, passed: 2, guessed: 0, workedAround: 1 });
  });

  it("gives every task the same weight with them too", () => {
    const score = shakedownScore([worked(run("a", "pass")), run("b", "pass")], []);
    expect(score?.tasks).toEqual([
      { taskId: "a", value: 50, counted: 1 },
      { taskId: "b", value: 100, counted: 1 },
    ]);
    expect(score?.value).toBe(75);
  });
});

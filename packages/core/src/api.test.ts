import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CheckSession,
  CheckSessionSchema,
  type RunClassification,
  SCHEMA_VERSION,
  ShakedownError,
  type Verdict,
} from "@shakedownhq/schemas";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CheckOptions,
  createShakedownWith,
  type ShakedownEvent,
  type ShakedownInternals,
} from "./api.js";
import type { CheckSessionEvent, RunCheckSessionOptions } from "./check-session/session.js";
import { writeTaskFolder } from "./generate/prove.js";
import { manifest } from "./judge/fixtures.test-helpers.js";
import type { PlannedRun } from "./orchestrator.js";
import { loadTask } from "./tasks.js";

// createShakedown().check() with stand-ins for the check itself and Docker:
// what it passes down, what it emits, and what it returns.

const KEY = "sk-or-v1-fake_key_for_api_tests_0001";
const DOCS = "https://docs.example.test/";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** An empty project folder: no config, no .env. */
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "shakedown-api-"));
  dirs.push(dir);
  return dir;
}

function checkSession(overrides: Partial<CheckSession> = {}): CheckSession {
  return CheckSessionSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    checkId: "20261207-120000-docs-example-test-ab12",
    startUrl: DOCS,
    startedAt: "2026-12-07T12:00:00.000Z",
    endedAt: "2026-12-07T12:10:00.000Z",
    generationId: "20261207-120000-docs-example-test-ab12",
    tasksRequested: 1,
    tasksAccepted: 1,
    models: [{ provider: "openrouter", id: "m/agent" }],
    repeats: 1,
    judge: false,
    budgetUsd: 5,
    costUsd: { generation: 0.1, agents: 0.2, judge: 0, total: 0.3 },
    runs: [],
    tasks: [],
    passRate: 0.5,
    docsPagesRead: 1,
    passedWithoutDocs: 0,
    skippedRuns: 0,
    ...overrides,
  });
}

/** A stand-in check that records its options, sends `events`, and finishes. */
function internals(events: CheckSessionEvent[] = []) {
  const calls: RunCheckSessionOptions[] = [];
  const order: string[] = [];
  const stand: ShakedownInternals = {
    dockerVersion: async () => {
      order.push("docker");
      return "27.0.0";
    },
    runCheckSession: async (options) => {
      order.push("check");
      calls.push(options);
      for (const event of events) options.onEvent?.(event);
      return { check: checkSession(), dir: join(options.loaded.paths.outDir, "checks", "c") };
    },
  };
  return { stand, calls, order };
}

const env = { OPENROUTER_API_KEY: KEY };

async function rejection(promise: Promise<unknown>): Promise<ShakedownError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ShakedownError);
  return error as ShakedownError;
}

describe("createShakedown().check()", () => {
  it("runs a check with Shakedown's defaults when there's no config", async () => {
    const cwd = folder();
    const { stand, calls, order } = internals();
    await createShakedownWith({ cwd, env }, stand).check({ target: { docsUrl: DOCS } });
    expect(order).toEqual(["docker", "check"]);
    expect(calls[0]).toMatchObject({
      startUrl: DOCS,
      budgetUsd: 5,
      models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
      repeats: 3,
      judge: false,
      analyze: true,
      fix: true,
      verify: true,
      count: 6,
      maxPages: 50,
      concurrency: 2,
    });
    expect(calls[0]?.helper.apiKey?.name).toBe("OPENROUTER_API_KEY");
    expect(calls[0]?.helper.model).toEqual({
      provider: "openrouter",
      id: "anthropic/claude-sonnet-5.5",
    });
    expect(calls[0]?.loaded.paths.outDir).toBe(join(cwd, ".shakedown"));
  });

  it("passes its options down: models as OpenRouter ids, and the signal", async () => {
    const { stand, calls } = internals();
    const controller = new AbortController();
    await createShakedownWith({ cwd: folder(), env }, stand).check({
      target: { docsUrl: DOCS },
      tasks: { generate: 2 },
      models: ["m/one", "m/two"],
      repeats: 4,
      budgetUsd: 1.5,
      judge: true,
      analyze: true,
      fix: false,
      verifyFixes: false,
      maxPages: 10,
      concurrency: 3,
      signal: controller.signal,
    });
    expect(calls[0]).toMatchObject({
      models: [
        { provider: "openrouter", id: "m/one" },
        { provider: "openrouter", id: "m/two" },
      ],
      count: 2,
      repeats: 4,
      budgetUsd: 1.5,
      judge: true,
      fix: false,
      verify: false,
      maxPages: 10,
      concurrency: 3,
    });
    expect(calls[0]?.signal).toBe(controller.signal);
  });

  it("uses the config's models and repeats, and reads keys from its .env", async () => {
    const cwd = folder();
    writeFileSync(
      join(cwd, "shakedown.config.mjs"),
      'export default { models: [{ provider: "openrouter", id: "m/configured" }], repeats: 2 };\n',
    );
    writeFileSync(join(cwd, ".env"), `OPENROUTER_API_KEY=${KEY}\n`);
    const { stand, calls } = internals();
    await createShakedownWith({ cwd, env: {} }, stand).check({ target: { docsUrl: DOCS } });
    expect(calls[0]).toMatchObject({
      models: [{ provider: "openrouter", id: "m/configured" }],
      repeats: 2,
    });
  });

  it("reads keys from the env it was given, not process.env", async () => {
    const { stand, calls } = internals();
    const error = await rejection(
      createShakedownWith({ cwd: folder(), env: {} }, stand).check({ target: { docsUrl: DOCS } }),
    );
    expect(error.code).toBe("MISSING_SECRET");
    expect(calls).toHaveLength(0);
  });

  it("refuses bad options before reading anything, naming the option", async () => {
    const { stand, order } = internals();
    const shakedown = createShakedownWith({ cwd: folder(), env }, stand);
    const bad: Array<[CheckOptions, string]> = [
      [{ target: { docsUrl: "ftp://docs.example.test" } }, "target.docsUrl"],
      [{ target: { docsUrl: DOCS }, models: [] }, "models"],
      [{ target: { docsUrl: DOCS }, models: ["m/a", "m/a"] }, "models"],
      [{ target: { docsUrl: DOCS }, models: [" m/a"] }, "models"],
      [{ target: { docsUrl: DOCS }, models: ["a", "b", "c", "d", "e", "f"] }, "models"],
      [{ target: { docsUrl: DOCS }, tasks: { generate: 0 } }, "tasks.generate"],
      [{ target: { docsUrl: DOCS }, tasks: { generate: 21 } }, "tasks.generate"],
      [{ target: { docsUrl: DOCS }, repeats: 1.5 }, "repeats"],
      [{ target: { docsUrl: DOCS }, concurrency: 9 }, "concurrency"],
      [{ target: { docsUrl: DOCS }, maxPages: 1001 }, "maxPages"],
      [{ target: { docsUrl: DOCS }, budgetUsd: 0 }, "budgetUsd"],
      [{ target: { docsUrl: DOCS }, budgetUsd: Number.NaN }, "budgetUsd"],
    ];
    for (const [options, name] of bad) {
      const error = await rejection(shakedown.check(options));
      expect(error.code, name).toBe("INVALID_ARGUMENT");
      expect(error.message, name).toContain(name);
    }
    expect(order).toEqual([]);
  });

  it("starts nothing when the signal has already fired", async () => {
    const { stand, order } = internals();
    const error = await rejection(
      createShakedownWith({ cwd: folder(), env }, stand).check({
        target: { docsUrl: DOCS },
        signal: AbortSignal.abort(),
      }),
    );
    expect(error.code).toBe("ABORTED");
    expect(order).toEqual([]);
  });

  it("returns the headline numbers and the saved records", async () => {
    const { stand } = internals();
    const report = await createShakedownWith({ cwd: folder(), env }, stand).check({
      target: { docsUrl: DOCS },
    });
    expect(report).toMatchObject({
      checkId: "20261207-120000-docs-example-test-ab12",
      shakedownScore: null,
      score: null,
      passRate: 0.5,
      costUsd: 0.3,
      findings: [],
      fixes: [],
      experiments: [],
    });
    expect(report.dir.endsWith(join("checks", "c"))).toBe(true);
  });
});

describe("createShakedown().check() events", () => {
  it("turns the check's internal events into the public ones", async () => {
    const dir = folder();
    const task = loadTask(
      writeTaskFolder(dir, { manifest: manifest({ id: "alpha" }), prompt: "Do it.\n" }),
    );
    const planned: PlannedRun = {
      task,
      agent: "opencode",
      model: { provider: "openrouter", id: "m/agent" },
      repeatIndex: 0,
    };
    const inExperiment: PlannedRun = {
      ...planned,
      arm: { experiment: { id: "e1", fixId: "f1", arm: "fix" } },
    };
    const verdict: Verdict = {
      schemaVersion: SCHEMA_VERSION,
      runId: "r1",
      status: "fail",
      reasons: [],
      checks: [],
    };
    const finished = {
      exitReason: "completed" as const,
      verdict,
      costUsd: 0.02,
      judgeCostUsd: 0,
      durationMs: 1,
    };
    const classification = { runId: "r1" } as unknown as RunClassification;
    const events: CheckSessionEvent[] = [
      {
        type: "generation",
        event: {
          type: "docs",
          pageMap: {
            schemaVersion: SCHEMA_VERSION,
            startUrl: DOCS,
            readAt: "2026-12-07T12:00:00.000Z",
            discovery: "links",
            pages: [],
            skipped: [],
            truncated: true,
          },
        },
      },
      { type: "generation", event: { type: "proving", attempt: 1, taskIds: ["alpha"] } },
      // A reference solution's run: reported as task-proved, never as an agent run.
      {
        type: "generation",
        event: {
          type: "run",
          event: { type: "started", runId: "p1", run: planned, position: 1, total: 1 },
        },
      },
      {
        type: "generation",
        event: { type: "proved", attempt: 1, taskId: "alpha", passed: true, problems: [] },
      },
      { type: "running", tasks: 1, runs: 1, agentsUsd: 2, judgeUsd: 0 },
      { type: "run", event: { type: "planned", runs: [planned] } },
      { type: "run", event: { type: "started", runId: "r1", run: planned, position: 1, total: 1 } },
      { type: "run", event: { type: "progress", runId: "r1", modelCalls: 1, costUsd: 0.01 } },
      {
        type: "run",
        event: { type: "finished", position: 1, total: 1, runId: "r1", run: planned, ...finished },
      },
      { type: "run", event: { type: "stopping", reason: "the budget is spent" } },
      { type: "analyzing", analysisUsd: 0.5, failedRuns: 1 },
      { type: "analysis", event: { type: "summarized", runs: 1, failed: 1, unreadable: 0 } },
      { type: "analysis", event: { type: "classified", classification, done: 1, of: 1 } },
      { type: "fixing", fixUsd: 0.5 },
      { type: "verifying", verifyUsd: 1 },
      {
        type: "verify",
        event: {
          type: "run",
          fixId: "f1",
          event: {
            type: "finished",
            position: 1,
            total: 1,
            runId: "r2",
            run: inExperiment,
            ...finished,
          },
        },
      },
    ];
    const { stand } = internals(events);
    const seen: ShakedownEvent[] = [];
    await createShakedownWith({ cwd: folder(), env }, stand).check({
      target: { docsUrl: DOCS },
      onEvent: (event) => seen.push(event),
    });
    const run = { taskId: "alpha", model: "m/agent" };
    expect(seen).toEqual([
      { type: "phase", phase: "reading-docs" },
      { type: "docs-read", pages: 0, truncated: true },
      { type: "phase", phase: "writing-tasks" },
      { type: "task-proved", taskId: "alpha", passed: true },
      { type: "phase", phase: "running-agents", budgetUsd: 2 },
      { type: "run-started", runId: "r1", ...run, purpose: "check" },
      {
        type: "run-finished",
        runId: "r1",
        ...run,
        purpose: "check",
        status: "fail",
        costUsd: 0.02,
      },
      { type: "warning", message: "No more runs start: the budget is spent" },
      { type: "phase", phase: "analyzing", budgetUsd: 0.5 },
      { type: "run-classified", classification },
      { type: "phase", phase: "fixing", budgetUsd: 0.5 },
      { type: "phase", phase: "verifying", budgetUsd: 1 },
      {
        type: "run-finished",
        runId: "r2",
        ...run,
        purpose: "experiment",
        experiment: { fixId: "f1", arm: "fix" },
        status: "fail",
        costUsd: 0.02,
      },
    ]);
  });
});

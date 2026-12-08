import { join } from "node:path";
import {
  type FinishedRun,
  type LoadedConfig,
  type RunAllOptions,
  type RunAllResult,
  SCHEMA_VERSION,
  Secret,
  ShakedownConfigSchema,
  ShakedownError,
  type Task,
  type VerdictStatus,
} from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import { displayPath, formatRunLine, formatSummary, runExitCode } from "./run.js";

const task = (id: string): Task => ({
  dir: `/p/tasks/${id}`,
  prompt: "Do it.\n",
  hash: "a".repeat(64),
  manifest: {
    id,
    title: id,
    version: 1,
    target: { docsUrl: "https://docs.example.test/" },
    difficulty: "easy",
    timeoutSec: 60,
    maxSteps: 20,
    tags: [],
    hosts: [],
    docsPages: [],
    checks: [{ id: "c", description: "C.", type: "fileExists", path: "a.txt" }],
    rubric: [],
  },
});

function finished(status: VerdictStatus, reasons: string[] = [], costUsd = 0.0123): FinishedRun {
  const runId = `20261203-120000-greet-r0-${status.slice(0, 4).padEnd(4, "0")}`;
  return {
    runId,
    run: {
      task: task("greet"),
      agent: "opencode",
      model: { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
      repeatIndex: 0,
    },
    exitReason: status === "error" ? "infra_error" : "completed",
    verdict: { schemaVersion: SCHEMA_VERSION, runId, status, reasons, checks: [] },
    costUsd,
    judgeCostUsd: 0,
    durationMs: 41_234,
  };
}

const outcome = (runs: FinishedRun[], extra: Partial<RunAllResult> = {}): RunAllResult => ({
  runs,
  skipped: 0,
  totalCostUsd: runs.reduce((sum, r) => sum + r.costUsd, 0),
  totalJudgeCostUsd: runs.reduce((sum, r) => sum + r.judgeCostUsd, 0),
  ...extra,
});

describe("formatRunLine", () => {
  it("shows the verdict, position, task, model, repeat, time, cost and run id", () => {
    expect(formatRunLine(finished("pass"), 1, 4, false)).toBe(
      "✓ pass [1/4] greet · openrouter/anthropic/claude-haiku-5.5 · repeat 1 (41.2s · $0.0123 · 20261203-120000-greet-r0-pass)\n",
    );
  });

  it("adds the first reason under a run that didn't pass", () => {
    const line = formatRunLine(
      finished("fail", ["Failed: It prints a temperature. Exit code 1.", "second"]),
      2,
      4,
      false,
    );
    expect(line).toMatch(/^✗ fail \[2\/4\]/);
    expect(line).toContain("\n    Failed: It prints a temperature. Exit code 1.\n");
    expect(line).not.toContain("second");
  });

  it("adds colors only when asked", () => {
    expect(formatRunLine(finished("pass"), 1, 1, false)).not.toContain("\u001b[");
    expect(formatRunLine(finished("pass"), 1, 1, true)).toContain("\u001b[32m✓ pass");
  });
});

describe("formatSummary", () => {
  it("counts verdicts, and leaves errors out of the pass rate", () => {
    const text = formatSummary(
      outcome([finished("pass"), finished("fail"), finished("error")]),
      ".shakedown",
      false,
    );
    expect(text).toContain("3 runs: 1 pass, 1 fail, 1 error · pass rate 50% · $0.0369");
    expect(text).toContain("Results: .shakedown/runs/");
  });

  it("says how many runs never started, and why", () => {
    const text = formatSummary(
      outcome([finished("pass")], { skipped: 3, stopReason: "the total budget of $1 is spent" }),
      ".shakedown",
      false,
    );
    expect(text).toContain("1 run: 1 pass · pass rate 100%");
    expect(text).toContain("3 not started: the total budget of $1 is spent");
  });

  it("adds the judge's cost when the judge read any run", () => {
    const plain = formatSummary(outcome([finished("pass")]), ".shakedown", false);
    expect(plain).not.toContain("judge");
    const run = finished("pass");
    const judgedRun: FinishedRun = {
      ...run,
      judgeCostUsd: 0.004,
      verdict: {
        ...run.verdict,
        judge: { status: "skipped", model: "m", reason: "the call failed" },
      },
    };
    const text = formatSummary(outcome([judgedRun]), ".shakedown", false);
    expect(text).toContain("pass rate 100% · $0.0123 · judge $0.0040");
  });
});

describe("displayPath", () => {
  it("is relative inside the current folder, and absolute outside it", () => {
    expect(displayPath("/p/.shakedown", "/p")).toBe(".shakedown");
    expect(displayPath("/p", "/p")).toBe(".");
    expect(displayPath("/tmp/demo/.shakedown", "/home/me/repo")).toBe("/tmp/demo/.shakedown");
  });
});

describe("runExitCode", () => {
  it("is 0 when the pass rate meets the minimum, 1 when it doesn't", () => {
    expect(runExitCode(outcome([finished("pass")]), 1)).toBe(ExitCode.Success);
    expect(runExitCode(outcome([finished("pass"), finished("fail")]), 1)).toBe(
      ExitCode.TasksFailed,
    );
    expect(runExitCode(outcome([finished("pass"), finished("fail")]), 0.5)).toBe(ExitCode.Success);
    // incomplete counts against the pass rate: the agent didn't finish.
    expect(runExitCode(outcome([finished("pass"), finished("incomplete")]), 1)).toBe(
      ExitCode.TasksFailed,
    );
  });

  it("is 3 when nothing could be judged, or the provider refused the key", () => {
    expect(runExitCode(outcome([finished("error"), finished("error")]), 0)).toBe(
      ExitCode.EnvironmentError,
    );
    expect(runExitCode(outcome([]), 0)).toBe(ExitCode.EnvironmentError);
    const refused = outcome([finished("pass")], {
      skipped: 1,
      stopReason: "the model provider refused the request: APIError (402): no credits",
    });
    expect(runExitCode(refused, 0)).toBe(ExitCode.EnvironmentError);
  });

  it("ignores errors when computing the pass rate", () => {
    expect(runExitCode(outcome([finished("pass"), finished("error")]), 1)).toBe(ExitCode.Success);
  });
});

describe("shakedown run", () => {
  const loaded: LoadedConfig = {
    path: "/p/shakedown.config.ts",
    config: ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: "m/one" }] }),
    paths: { tasksDir: "/p/tasks", outDir: join(process.cwd(), ".shakedown") },
    hash: "c".repeat(64),
  };

  const KEY = [
    {
      secret: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
      hosts: ["openrouter.ai"],
      methods: "any" as const,
    },
  ];

  function harness(
    runAll: CliDeps["runAll"],
    config: Record<string, unknown> = {},
    secrets: ReturnType<CliDeps["resolveSecrets"]> = [],
  ) {
    let out = "";
    let err = "";
    const calls: { runAll: RunAllOptions[]; loadTask: string[]; signal: string[] } = {
      runAll: [],
      loadTask: [],
      signal: [],
    };
    const deps: CliDeps = {
      ...defaultDeps,
      loadConfig: async () => ({
        ...structuredClone(loaded),
        config: ShakedownConfigSchema.parse({
          models: [{ provider: "openrouter", id: "m/one" }],
          ...config,
        }),
      }),
      loadTasks: () => [task("a"), task("b")],
      loadTask: (dir) => {
        calls.loadTask.push(dir);
        return task("only");
      },
      readEnvFile: () => ({}),
      resolveSecrets: () => secrets,
      installSignalCleanup: () => {
        calls.signal.push("installed");
        return () => calls.signal.push("uninstalled");
      },
      runAll: async (options) => {
        calls.runAll.push(options);
        return runAll(options);
      },
    };
    const io = {
      stdout: (t: string) => {
        out += t;
      },
      stderr: (t: string) => {
        err += t;
      },
    };
    return { deps, io, calls, out: () => out, err: () => err };
  }

  it("runs every task, prints each run and a summary, and exits by the pass rate", async () => {
    const h = harness(async (options) => {
      options.onEvent?.({ type: "finished", position: 1, total: 2, ...finished("pass") });
      options.onEvent?.({
        type: "finished",
        position: 2,
        total: 2,
        ...finished("fail", ["Failed: C."]),
      });
      return outcome([finished("pass"), finished("fail", ["Failed: C."])]);
    });
    const code = await run(["node", "shakedown", "run"], h.io, h.deps);
    expect(code).toBe(ExitCode.TasksFailed);
    const [options] = h.calls.runAll;
    expect(options?.tasks.map((t) => t.manifest.id)).toEqual(["a", "b"]);
    expect(options?.concurrency).toBe(2);
    expect(h.out()).toContain("✓ pass [1/2] greet");
    expect(h.out()).toContain("✗ fail [2/2] greet");
    expect(h.out()).toContain("2 runs: 1 pass, 1 fail · pass rate 50%");
    expect(h.out()).toContain("Results: .shakedown/runs/");
    expect(h.calls.signal).toEqual(["installed", "uninstalled"]);
  });

  it("with --json prints each run's verdict and where it's saved, and nothing else on stdout", async () => {
    const h = harness(async (options) => {
      options.onEvent?.({
        type: "finished",
        position: 1,
        total: 1,
        ...finished("fail", ["Failed: C."]),
      });
      return outcome([finished("fail", ["Failed: C."])]);
    });
    expect(await run(["node", "shakedown", "run", "--json"], h.io, h.deps)).toBe(
      ExitCode.TasksFailed,
    );
    const parsed = JSON.parse(h.out());
    const { runId } = finished("fail");
    expect(parsed).toMatchObject({
      command: "run",
      ok: true,
      skipped: 0,
      costUsd: { agents: expect.any(Number), judge: 0 },
    });
    expect(parsed.runs).toHaveLength(1);
    expect(parsed.runs[0]).toMatchObject({
      runId,
      path: join(process.cwd(), ".shakedown", "runs", runId),
      taskId: "greet",
      verdict: { status: "fail", reasons: ["Failed: C."] },
    });
  });

  it("prints a warning on stderr, and it doesn't change the exit code", async () => {
    const h = harness(async (options) => {
      options.onEvent?.({
        type: "warning",
        runId: "r1",
        message: "could not remove shakedown-r1-internal. The next run removes leftovers.",
      });
      return outcome([finished("pass")]);
    });
    const code = await run(["node", "shakedown", "run"], h.io, h.deps);
    expect(code).toBe(ExitCode.Success);
    expect(h.err()).toContain(
      "Warning: r1: could not remove shakedown-r1-internal. The next run removes leftovers.",
    );
    expect(h.out()).not.toContain("Warning");
  });

  it("passes --task, --repeats and --concurrency through, and honours --min-pass-rate", async () => {
    const h = harness(async () => outcome([finished("pass"), finished("fail")]));
    const code = await run(
      [
        "node",
        "shakedown",
        "run",
        "-t",
        "tasks/only",
        "-r",
        "3",
        "-j",
        "4",
        "--min-pass-rate",
        "0.5",
      ],
      h.io,
      h.deps,
    );
    expect(code).toBe(ExitCode.Success);
    expect(h.calls.loadTask).toEqual([join(process.cwd(), "tasks/only")]);
    const [options] = h.calls.runAll;
    expect(options?.tasks.map((t) => t.manifest.id)).toEqual(["only"]);
    expect(options?.loaded.config.repeats).toBe(3);
    expect(options?.concurrency).toBe(4);
  });

  it("rejects bad numbers before loading anything", async () => {
    for (const args of [
      ["-j", "9"],
      ["-j", "1.5"],
      ["-r", "0"],
      ["--min-pass-rate", "2"],
      ["--min-pass-rate", ""],
    ]) {
      const h = harness(async () => outcome([]));
      const code = await run(["node", "shakedown", "run", ...args], h.io, h.deps);
      expect(code).toBe(ExitCode.UsageOrConfigError);
      expect(h.err()).toMatch(/must be (a whole number|a number) from/);
      expect(h.calls.runAll).toEqual([]);
    }
  });

  it("uninstalls the signal handler even when the runs fail to start", async () => {
    const h = harness(async () => {
      throw new ShakedownError("DOCKER_UNAVAILABLE", "cannot reach the Docker engine");
    });
    const code = await run(["node", "shakedown", "run"], h.io, h.deps);
    expect(code).toBe(ExitCode.EnvironmentError);
    expect(h.err()).toContain("cannot reach the Docker engine");
    expect(h.calls.signal).toEqual(["installed", "uninstalled"]);
  });

  it("judges only when the config turns the judge on, and not with --no-judge", async () => {
    const off = harness(async () => outcome([finished("pass")]), {}, KEY);
    await run(["node", "shakedown", "run"], off.io, off.deps);
    expect(off.calls.runAll[0]?.judge).toBeUndefined();

    const on = harness(async () => outcome([finished("pass")]), { judge: {} }, KEY);
    await run(["node", "shakedown", "run"], on.io, on.deps);
    expect(on.calls.runAll[0]?.judge).toBeTypeOf("function");

    const skipped = harness(async () => outcome([finished("pass")]), { judge: {} }, KEY);
    await run(["node", "shakedown", "run", "--no-judge"], skipped.io, skipped.deps);
    expect(skipped.calls.runAll[0]?.judge).toBeUndefined();
  });

  it("refuses to start when the judge is on and the model key isn't set", async () => {
    const h = harness(async () => outcome([finished("pass")]), { judge: {} }, []);
    const code = await run(["node", "shakedown", "run"], h.io, h.deps);
    expect(code).toBe(ExitCode.EnvironmentError);
    expect(h.err()).toContain("not set: OPENROUTER_API_KEY");
    expect(h.err()).toContain("--no-judge");
    expect(h.calls.runAll).toEqual([]);
    expect(h.calls.signal).toEqual([]);
  });

  it("says on stderr when it's judging a run", async () => {
    const h = harness(
      async (options) => {
        options.onEvent?.({ type: "judging", runId: "r1" });
        return outcome([finished("pass")]);
      },
      { judge: {} },
      KEY,
    );
    await run(["node", "shakedown", "run"], h.io, h.deps);
    expect(h.err()).toContain("  judging r1\n");
    expect(h.out()).not.toContain("judging");
  });

  it("is listed in --help", async () => {
    let out = "";
    await run(["node", "shakedown", "--help"], {
      stdout: (t) => {
        out += t;
      },
      stderr: () => {},
    });
    expect(out).toMatch(/run \[options\]\s+run the tasks/);
  });
});

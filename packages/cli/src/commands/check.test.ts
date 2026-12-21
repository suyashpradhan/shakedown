import { join } from "node:path";
import {
  type CheckSession,
  type LoadedConfig,
  liftBetween,
  type RunCheckSessionOptions,
  SCHEMA_VERSION,
  Secret,
  ShakedownConfigSchema,
  ShakedownError,
} from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import {
  checkExitCode,
  duration,
  formatCheckSummary,
  parseModelIds,
  printCheckEvent,
} from "./check.js";

describe("the analyzing line", () => {
  it("names the failed runs, and is left out when none failed", () => {
    let err = "";
    const ctx = { io: { stdout: () => {}, stderr: (t: string) => (err += t) } } as never;
    printCheckEvent({ type: "analyzing", analysisUsd: 0.3, failedRuns: 1 }, ctx, false);
    expect(err).toBe("\nAnalyzing 1 failed run · classifier up to $0.30\n");
    err = "";
    printCheckEvent({ type: "analyzing", analysisUsd: 0.3, failedRuns: 0 }, ctx, false);
    expect(err).toBe("");
  });
});

describe("a narrow read in the summary", () => {
  it("says the tasks came from few pages, and which URL to check instead", () => {
    const text = formatCheckSummary(session(), DIR_FOR_NARROW, false, { pagesRead: 1 });
    expect(text).toContain(
      "The tasks were written from 1 docs page, and only pages under /en/docs/ count as docs read. " +
        "To check more of the docs: shakedown check https://open-meteo.test/en/",
    );
    expect(formatCheckSummary(session(), DIR_FOR_NARROW, false, { pagesRead: 12 })).not.toContain(
      "count as docs read",
    );
    expect(formatCheckSummary(session(), DIR_FOR_NARROW, false)).not.toContain(
      "count as docs read",
    );
  });
});

const DIR_FOR_NARROW = "/tmp/narrow-check";

const cwd = process.cwd();
const HAIKU = { provider: "openrouter" as const, id: "anthropic/claude-haiku-5.5" };

function session(overrides: Partial<CheckSession> = {}): CheckSession {
  const run = (taskId: string, status: CheckSession["runs"][number]["status"], pages: number) => ({
    runId: `20261204-121000-${taskId}-r0-ab12`,
    taskId,
    model: HAIKU,
    status,
    docsPagesRead: pages,
  });
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: "20261204-120000-open-meteo-test-ab12",
    startUrl: "https://open-meteo.test/en/docs",
    startedAt: "2026-12-04T12:00:00.000Z",
    endedAt: "2026-12-04T12:30:00.000Z",
    generationId: "20261204-120000-open-meteo-test-cd34",
    tasksRequested: 3,
    tasksAccepted: 3,
    models: [HAIKU],
    repeats: 2,
    judge: false,
    budgetUsd: 5,
    costUsd: { generation: 0.61, agents: 0.0123, judge: 0, total: 0.6223 },
    runs: [
      run("current-temperature", "pass", 2),
      run("current-temperature", "pass", 0),
      run("air-quality", "pass", 1),
      run("air-quality", "fail", 3),
      run("marine", "fail", 1),
      run("marine", "error", 0),
    ],
    tasks: [
      {
        taskId: "current-temperature",
        title: "Current temperature",
        runs: 2,
        pass: 2,
        fail: 0,
        incomplete: 0,
        error: 0,
        passRate: 1,
        docsPagesRead: 1,
        passedWithoutDocs: 1,
      },
      {
        taskId: "air-quality",
        title: "Air quality",
        runs: 2,
        pass: 1,
        fail: 1,
        incomplete: 0,
        error: 0,
        passRate: 0.5,
        docsPagesRead: 2,
        passedWithoutDocs: 0,
      },
      {
        taskId: "marine",
        title: "Marine",
        runs: 2,
        pass: 0,
        fail: 1,
        incomplete: 0,
        error: 1,
        passRate: 0,
        docsPagesRead: 1,
        passedWithoutDocs: 0,
      },
    ],
    passRate: 0.6,
    docsPagesRead: 1.4,
    passedWithoutDocs: 1,
    skippedRuns: 0,
    ...overrides,
  };
}

const DIR = join(cwd, ".shakedown/checks/20261204-120000-open-meteo-test-ab12");

describe("duration", () => {
  it("reads at a glance: seconds, minutes and seconds, hours and minutes", () => {
    expect(duration(4_400)).toBe("4s");
    expect(duration(185_000)).toBe("3m 05s");
    expect(duration(3_720_000)).toBe("1h 02m");
  });
});

describe("formatCheckSummary", () => {
  it("shows each task's passes and docs read, flags passes without docs, and the cost", () => {
    expect(formatCheckSummary(session(), DIR, false)).toBe(
      [
        "",
        "Checked https://open-meteo.test/en/docs · 3 of 3 tasks written · anthropic/claude-haiku-5.5 · 2 repeats",
        "  ✓ current-temperature  2/2 pass · 1.0 docs page a run",
        "  ~ air-quality          1/2 pass · 2.0 docs pages a run",
        "  ✗ marine               0/1 pass · 1.0 docs page a run · 1 error",
        "6 runs: 3 pass, 2 fail, 1 error · pass rate 60% · 1.4 docs pages a run",
        "1 pass read no docs: the model may have known the API already, so it doesn't show the docs work.",
        "Cost $0.6223 of $5 · tasks $0.6100 · agents $0.0123",
        "Tasks: .shakedown/checks/20261204-120000-open-meteo-test-ab12/tasks (copy them into tasks/ to run them again with shakedown run)",
        "Record: .shakedown/checks/20261204-120000-open-meteo-test-ab12/check.json",
        "",
        "See every run, finding and fix in the dashboard: shakedown view",
        "",
      ].join("\n"),
    );
  });

  it("names tasks whose prompts give away what the docs teach (ADR 0077)", () => {
    const base = session();
    const [first, second] = base.tasks;
    if (first === undefined || second === undefined) throw new Error("fixture");
    const one = formatCheckSummary(
      session({ tasks: [{ ...first, promptLeaks: ["showZero", "data-tone"] }, second] }),
      DIR,
      false,
    );
    expect(one).toContain(
      "\n1 task names what the docs should teach, so a docs change there can't fail it: current-temperature (showZero, data-tone). Describe the goal in prompt.md instead.\n",
    );
    const two = formatCheckSummary(
      session({
        tasks: [
          { ...first, promptLeaks: ["showZero"] },
          { ...second, promptLeaks: ["createTheme"] },
        ],
      }),
      DIR,
      false,
    );
    expect(two).toContain(
      "2 tasks name what the docs should teach, so a docs change there can't fail them: current-temperature (showZero); air-quality (createTheme).",
    );
    expect(formatCheckSummary(base, DIR, false)).not.toContain("should teach");
  });

  it("lists the tasks the docs couldn't support, with what the API said (ADR 0079)", () => {
    const text = formatCheckSummary(
      session({
        tasksRequested: 5,
        unproved: [
          {
            taskId: "pay-an-order",
            title: "Pay an order",
            docsPages: ["https://open-meteo.test/en/docs/payments"],
            refused: {
              method: "POST",
              endpoint: "/api/v1/payments",
              status: 422,
              code: "invalid_amount",
              message: "amount must be an integer number of cents",
            },
          },
          { title: "Refund a payment", docsPages: [] },
        ],
      }),
      DIR,
      false,
    );
    expect(text).toContain(
      "· 3 of 5 tasks written, 2 couldn't be proved from the docs · anthropic/claude-haiku-5.5",
    );
    expect(text).toContain(
      [
        "6 runs: 3 pass, 2 fail, 1 error · pass rate 60% · 1.4 docs pages a run",
        "2 tasks couldn't be proved from the docs. For 1, the writer followed the docs and the API refused: the docs likely say something the API doesn't do.",
        "  ! pay-an-order · /en/docs/payments",
        '    POST /api/v1/payments → 422 invalid_amount: "amount must be an integer number of cents"',
        "  ! Refund a payment",
        "  Not in the score: agents never ran these. The generation record has each solution's runs.",
        "1 pass read no docs:",
      ].join("\n"),
    );
    expect(formatCheckSummary(session(), DIR, false)).not.toContain("couldn't be proved");
  });

  it("names committed tasks as such, and doesn't tell you to copy them anywhere", () => {
    const text = formatCheckSummary(session(), DIR, false, { committed: true });
    expect(text).toMatch(/Checked \S+ · \d+ committed tasks? · /);
    expect(text).not.toContain("tasks written");
    expect(text).not.toContain("copy them into tasks/");
  });

  it("says when nothing was run, and why", () => {
    const none = formatCheckSummary(
      session({ tasksAccepted: 0, tasks: [], runs: [], passRate: null, docsPagesRead: null }),
      DIR,
      false,
    );
    expect(none).toContain("No task survived, so nothing was run.");
    expect(none).not.toContain("Tasks:");
    // Nothing ran, so there's nothing to see in the dashboard.
    expect(none).not.toContain("shakedown view");
    const spent = formatCheckSummary(
      session({
        runs: [],
        skippedRuns: 6,
        stopReason: "the budget of $1 was spent writing the tasks ($1.0200)",
        judge: true,
      }),
      DIR,
      false,
    );
    expect(spent).toContain("6 not run: the budget of $1 was spent writing the tasks ($1.0200)");
    expect(spent).toContain("· judged");
    expect(spent).toContain("· judge $0.0000");
  });
});

describe("checkExitCode", () => {
  it("exits 0 when the check ran, whatever the pass rate, unless a minimum is asked for", () => {
    expect(checkExitCode(session(), 0)).toBe(ExitCode.Success);
    expect(checkExitCode(session(), 0.6)).toBe(ExitCode.Success);
    expect(checkExitCode(session(), 0.7)).toBe(ExitCode.TasksFailed);
  });

  it("exits 1 with no task, 2 when the budget ran out first, 3 when nothing could be judged", () => {
    expect(checkExitCode(session({ tasksAccepted: 0, runs: [] }), 0)).toBe(ExitCode.TasksFailed);
    expect(checkExitCode(session({ runs: [], skippedRuns: 6 }), 0)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(checkExitCode(session({ passRate: null }), 0)).toBe(ExitCode.EnvironmentError);
    expect(
      checkExitCode(session({ stopReason: "the model provider refused the request: (401)" }), 0),
    ).toBe(ExitCode.EnvironmentError);
  });
});

describe("parseModelIds", () => {
  it("reads comma-separated model ids, and refuses none, duplicates or too many", () => {
    expect(parseModelIds("a/one, b/two")).toEqual(["a/one", "b/two"]);
    for (const bad of [",", "a/one,a/one", "a,b,c,d,e,f"]) {
      expect(() => parseModelIds(bad)).toThrow(ShakedownError);
    }
  });
});

describe("shakedown check", () => {
  const modelKey = {
    secret: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
    hosts: ["openrouter.ai"],
    methods: "any" as const,
  };

  function harness(
    config: Record<string, unknown> = {},
    fromFile = false,
    overrides: Partial<CliDeps> = {},
  ) {
    let out = "";
    let err = "";
    const order: string[] = [];
    const calls: { session: RunCheckSessionOptions[]; config: unknown[] } = {
      session: [],
      config: [],
    };
    const loaded: LoadedConfig = {
      path: join(cwd, "shakedown.config.ts"),
      config: ShakedownConfigSchema.parse({ models: [HAIKU], ...config }),
      paths: { tasksDir: join(cwd, "tasks"), outDir: join(cwd, ".shakedown") },
      hash: "c".repeat(64),
    };
    const deps: CliDeps = {
      ...defaultDeps,
      loadConfigOrDefaults: async (options) => {
        calls.config.push(options);
        return { ...loaded, fromFile };
      },
      readEnvFile: () => ({}),
      resolveSecrets: () => [modelKey],
      dockerVersion: async () => {
        order.push("docker");
        return {
          client: { version: "29.0.0", context: "default" },
          server: { version: "29.0.0", apiVersion: "1.52", os: "linux", arch: "arm64" },
        };
      },
      installSignalCleanup: () => () => {},
      runCheckSession: async (options) => {
        order.push("check");
        calls.session.push(options);
        options.onEvent?.({ type: "running", tasks: 3, runs: 6, agentsUsd: 4.39, judgeUsd: 0 });
        return { check: session(), dir: DIR };
      },
      ...overrides,
    };
    const io = {
      stdout: (t: string) => {
        out += t;
      },
      stderr: (t: string) => {
        err += t;
      },
    };
    return { deps, io, calls, order, out: () => out, err: () => err };
  }

  const check = (h: ReturnType<typeof harness>, ...args: string[]) =>
    run(["node", "shakedown", "check", "https://open-meteo.test/en/docs", ...args], h.io, h.deps);

  it("previews the real defaults without requiring keys, Docker or a check", async () => {
    const h = harness({}, false, {
      resolveSecrets: () => {
        throw new Error("must not require credentials");
      },
      readEnvFile: () => ({ OPENROUTER_API_KEY: "sk-or-fake-keep-private" }),
    });
    expect(await check(h, "--dry-run")).toBe(0);
    expect(h.out()).toContain("up to 18 agent runs");
    expect(h.out()).toContain("OPENROUTER_API_KEY (ok)");
    expect(h.out()).toContain("budget $5");
    expect(h.out()).not.toContain("keep-private");
    expect(h.order).toEqual([]);
  });

  it("omits credentials and query strings and reports missing keys in a preview", async () => {
    const h = harness({ secrets: [{ env: "DEMO_MISSING_TEST_SECRET", hosts: ["api.test"] }] });
    const url = "https://user:private@docs.test/guide?token=private#private";
    expect(
      await run(["node", "shakedown", "check", url, "--dry-run", "--json"], h.io, h.deps),
    ).toBe(0);
    expect(h.out() + h.err()).not.toContain("private");
    const { plan } = JSON.parse(h.out());
    expect(plan.target).toBe("https://docs.test/guide");
    expect(plan.keys).toContainEqual({ name: "DEMO_MISSING_TEST_SECRET", state: "missing" });
    expect(plan.maxVerificationRuns).toBeGreaterThan(0);
    expect(h.order).toEqual([]);
  });

  it("previews selected models, config and flags without serializing the environment", async () => {
    const h = harness(
      {
        repeats: 5,
        judge: {},
        secrets: [{ env: "TEST_SHAKEDOWN_PRODUCT_KEY", hosts: ["api.test"] }],
      },
      true,
      {
        readEnvFile: () => ({ TEST_SHAKEDOWN_PRODUCT_KEY: "sk_test_fake_private" }),
      },
    );
    expect(
      await check(
        h,
        "--dry-run",
        "--json",
        "--models",
        "one,two",
        "-n",
        "3",
        "--budget",
        "2",
        "--no-fix",
      ),
    ).toBe(0);
    expect(h.out()).not.toContain("sk_test_fake_private");
    const result = JSON.parse(h.out());
    expect(result).toMatchObject({
      ok: true,
      command: "check",
      dryRun: true,
      plan: {
        tasks: 3,
        repeats: 5,
        runs: 30,
        budgetUsd: 2,
        estimatedCostUsd: null,
        maxVerificationRuns: 0,
        destinations: ["open-meteo.test", "openrouter.ai", "api.test"],
        models: [{ id: "one" }, { id: "two" }],
        helpers: { judge: {}, classifier: {}, generator: {} },
      },
    });
    expect(result.plan.keys).toContainEqual({ name: "TEST_SHAKEDOWN_PRODUCT_KEY", state: "ok" });
    expect(result.plan.helpers.fixer).toBeUndefined();
    expect(h.order).toEqual([]);
  });

  it("previews committed tasks and runs only the first one with --smoke", async () => {
    const tasks = ["first", "second"].map(
      (id) => ({ manifest: { id, hosts: ["task.test"] } }) as never,
    );
    const h = harness({ repeats: 5, judge: {}, models: [HAIKU, { ...HAIKU, id: "other" }] }, true, {
      loadTasks: () => tasks,
    });
    expect(await check(h, "--dry-run", "--tasks-dir", "--json")).toBe(0);
    expect(JSON.parse(h.out()).plan).toMatchObject({
      runs: 20,
      tasks: 2,
      taskIds: ["first", "second"],
      destinations: ["open-meteo.test", "openrouter.ai", "task.test"],
    });
    expect(h.order).toEqual([]);
    expect(await check(h, "--smoke", "--tasks-dir")).toBe(0);
    expect(h.order).toEqual(["docker", "check"]);
    expect(h.calls.session[0]).toMatchObject({
      count: 1,
      models: [HAIKU],
      repeats: 1,
      tasks: [tasks[0]],
      budgetUsd: 1,
      judge: false,
      analyze: false,
      fix: false,
      verify: false,
    });
    expect(h.out()).toContain("Setup worked");
    expect(h.out()).toContain(
      "shakedown check https://open-meteo.test/en/docs --tasks-dir --budget 1",
    );
  });

  it("combines a dry run with smoke and respects an explicit model and budget", async () => {
    const h = harness({ repeats: 4, judge: {} }, true);
    const args = ["--smoke", "--models", "example/one", "--budget", "0.45"];
    expect(await check(h, ...args, "--dry-run", "--json")).toBe(0);
    expect(JSON.parse(h.out()).plan).toMatchObject({
      smoke: true,
      runs: 1,
      budgetUsd: 0.45,
      models: [{ id: "example/one" }],
      helpers: { generator: {} },
      maxVerificationRuns: 0,
    });
    expect(h.order).toEqual([]);
    expect(await check(h, ...args)).toBe(0);
    expect(h.calls.session[0]).toMatchObject({
      models: [{ id: "example/one" }],
      repeats: 1,
      budgetUsd: 0.45,
      count: 1,
      judge: false,
      analyze: false,
      fix: false,
      verify: false,
    });
  });

  it("separates setup from a failed task and keeps options in the next command", async () => {
    const h = harness({}, false, {
      loadTasks: () => [{ manifest: { id: "first", hosts: [] } } as never],
      runCheckSession: async () => ({ check: session({ passRate: 0 }), dir: DIR }),
    });
    expect(await check(h, "--smoke", "--tasks-dir", "team docs", "--budget", "0.5")).toBe(0);
    expect(h.out()).toContain("Setup worked");
    expect(h.out()).toContain("--tasks-dir 'team docs' --budget 0.5");
    const privateUrl = harness();
    expect(
      await run(
        ["node", "shakedown", "check", "https://docs.test/?private=1", "--smoke"],
        privateUrl.io,
        privateUrl.deps,
      ),
    ).toBe(0);
    expect(privateUrl.out()).toContain("set --budget explicitly");
    expect(privateUrl.out()).not.toContain("private=1");
    const error = harness({}, false, {
      runCheckSession: async () => ({ check: session({ passRate: null }), dir: DIR }),
    });
    expect(await check(error, "--smoke", "--json")).toBe(ExitCode.EnvironmentError);
    expect(JSON.parse(error.out())).toMatchObject({ smoke: true, setupOk: false });
  });

  it("rejects conflicting smoke settings and malformed URLs before starting a check", async () => {
    const h = harness();
    for (const args of [["--models", "one,two"], ["-r", "2"], ["-n", "3"], ["--judge"]]) {
      expect(await check(h, "--smoke", ...args)).toBe(2);
    }
    expect(await run(["node", "shakedown", "check", "https://", "--dry-run"], h.io, h.deps)).toBe(
      2,
    );
    expect(h.calls.config).toEqual([]);
    expect(h.order).toEqual([]);
  });

  it("runs committed tasks with --tasks-dir: a folder given, or the config's tasksDir (ADR 0076)", async () => {
    const loads: string[] = [];
    const task = { dir: "/t/a", manifest: { id: "a" }, prompt: "", hash: "h" } as never;
    const h = harness({}, false, {
      loadTasks: (dir: string) => {
        loads.push(dir);
        return [task];
      },
    });
    expect(await check(h, "--tasks-dir", "docs-tasks")).toBe(ExitCode.Success);
    expect(await check(h, "--tasks-dir")).toBe(ExitCode.Success);
    expect(await check(h)).toBe(ExitCode.Success);
    expect(loads).toEqual([join(process.cwd(), "docs-tasks"), join(cwd, "tasks")]);
    expect(h.calls.session.map((s) => s.tasks)).toEqual([[task], [task], undefined]);
  });

  it("without a config: Haiku, 3 repeats, $5, no judge; Docker checked before any model call", async () => {
    const h = harness();
    expect(await check(h)).toBe(ExitCode.Success);
    expect(h.order).toEqual(["docker", "check"]);
    expect(h.calls.config).toEqual([{ defaultModel: HAIKU }]);
    expect(h.calls.session[0]).toMatchObject({
      startUrl: "https://open-meteo.test/en/docs",
      helper: { explicit: false, apiKey: modelKey.secret },
      budgetUsd: 5,
      models: [HAIKU],
      repeats: 3,
      judge: false,
      analyze: true,
      fix: true,
      count: 6,
      maxPages: 50,
      concurrency: 2,
    });
    expect(h.err()).toContain("Running agents: 3 tasks, 6 runs · agents up to $4.39");
    expect(h.out()).toContain("pass rate 60%");
  });

  it("takes the config's models, repeats and judge, and the flags over them", async () => {
    const config = {
      models: [{ provider: "openrouter", id: "m/config" }],
      repeats: 5,
      judge: {},
    };
    const fromConfig = harness(config, true);
    await check(fromConfig);
    expect(fromConfig.calls.session[0]).toMatchObject({
      models: [{ provider: "openrouter", id: "m/config" }],
      repeats: 5,
      judge: true,
    });

    const flags = harness(config, true);
    await check(
      flags,
      "--models",
      "a/one,b/two",
      "-r",
      "2",
      "--no-judge",
      "--budget",
      "1.5",
      "-n",
      "4",
      "--generator-model",
      "m/writer",
    );
    expect(flags.calls.session[0]).toMatchObject({
      models: [
        { provider: "openrouter", id: "a/one" },
        { provider: "openrouter", id: "b/two" },
      ],
      repeats: 2,
      judge: false,
      budgetUsd: 1.5,
      count: 4,
      generatorModel: "m/writer",
    });

    const judged = harness();
    await check(judged, "--judge");
    expect(judged.calls.session[0]?.judge).toBe(true);
  });

  it("refuses a bad budget or URL before doing anything", async () => {
    for (const args of [
      ["--budget", "0"],
      ["--budget", "abc"],
      ["-r", "0"],
    ]) {
      const h = harness();
      expect(await check(h, ...args)).toBe(ExitCode.UsageOrConfigError);
      expect(h.order).toEqual([]);
    }
    const h = harness();
    expect(await run(["node", "shakedown", "check", "open-meteo.test"], h.io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
  });

  it("stops before any model call when Docker isn't running, or the key isn't set", async () => {
    const noDocker = harness({}, false, {
      dockerVersion: async () => {
        throw new ShakedownError("DOCKER_UNAVAILABLE", "Docker isn't running");
      },
    });
    expect(await check(noDocker)).toBe(ExitCode.EnvironmentError);
    expect(noDocker.calls.session).toEqual([]);

    const noKey = harness({}, false, { resolveSecrets: () => [] });
    expect(await check(noKey)).toBe(ExitCode.EnvironmentError);
    expect(noKey.order).toEqual([]);
    expect(noKey.err()).toContain("not set: OPENROUTER_API_KEY");
  });

  it("analyses by default, prints the top findings, and can be told not to", async () => {
    const withFindings = harness({}, false, {
      runCheckSession: async (options) => {
        options.onEvent?.({ type: "analyzing", analysisUsd: 0.44, failedRuns: 2 });
        return {
          check: session(),
          dir: DIR,
          analysis: {
            path: join(DIR, "analysis.json"),
            analysis: {
              schemaVersion: SCHEMA_VERSION,
              checkId: session().checkId,
              analyzedAt: "2026-12-04T13:00:00.000Z",
              classifierModel: "anthropic/claude-sonnet-5.5",
              docsShown: true,
              costUsd: 0,
              summaries: [],
              classifications: [],
              findings: [],
              unreadable: [],
            },
          },
        };
      },
    });
    await check(withFindings, "--classifier-model", "m/classifier");
    expect(withFindings.err()).toContain("Analyzing 2 failed runs · classifier up to $0.44");
    expect(withFindings.out()).toContain("No run failed.");
    expect(withFindings.out()).toContain("analysis.json");

    const off = harness();
    await check(off, "--no-analyze");
    expect(off.calls.session[0]?.analyze).toBe(false);
    expect(off.out()).not.toContain("analysis.json");
  });

  it("proposes fixes for the top findings, shows each under its finding, and can be told not to", async () => {
    const gap = {
      id: "docs-gap-3f2a1c9e",
      category: "docs_gap" as const,
      target: { kind: "docs_page" as const, url: "https://open-meteo.com/en/docs" },
      title: "The docs never name the marine API.",
      rootCauses: [{ text: "The docs never name the marine API.", runIds: ["r1"] }],
      runs: [
        {
          runId: "r1",
          taskId: "marine",
          confidence: "high" as const,
          source: "model" as const,
          rootCause: "The docs never name the marine API.",
          evidence: [],
        },
      ],
      tasks: [{ taskId: "marine", failedRuns: 1, totalRuns: 3 }],
      confidence: { high: 1, medium: 0, low: 0 },
      costUsd: 0.01,
    };
    const seen: Array<{ fix: boolean; fixerModel?: string }> = [];
    const fixed = harness({}, false, {
      runCheckSession: async (options) => {
        seen.push({
          fix: options.fix,
          ...(options.fixerModel === undefined ? {} : { fixerModel: options.fixerModel }),
        });
        options.onEvent?.({ type: "fixing", fixUsd: 0.44 });
        options.onEvent?.({
          type: "fix",
          event: { type: "fixing", findings: 1, fixable: 1 },
        });
        return {
          check: session(),
          dir: DIR,
          analysis: {
            path: join(DIR, "analysis.json"),
            analysis: {
              schemaVersion: SCHEMA_VERSION,
              checkId: session().checkId,
              analyzedAt: "2026-12-04T13:00:00.000Z",
              classifierModel: "anthropic/claude-sonnet-5.5",
              docsShown: true,
              costUsd: 0.01,
              summaries: [],
              classifications: [],
              findings: [gap],
              unreadable: [],
            },
          },
          fixes: {
            path: join(DIR, "fixes.json"),
            fixes: {
              schemaVersion: SCHEMA_VERSION,
              checkId: session().checkId,
              updatedAt: "2026-12-04T14:00:00.000Z",
              fixes: [],
            },
            records: [
              {
                status: "proposed",
                id: "docs-gap-3f2a1c9e-patch",
                findingId: gap.id,
                change: {
                  kind: "docs_patch",
                  pageUrl: "https://open-meteo.com/en/docs",
                  pageHash: "c".repeat(64),
                  edits: [{ op: "insert_after", quote: "x", text: "y" }],
                  diff: "@@ -1 +1 @@\n-x\n+xy\n",
                },
                verifiable: true,
                summary: "Link the marine API from the docs root",
                rationale: "…",
                evidence: ["R1.S2"],
                unknownCitations: [],
                model: "m/fixer",
                costUsd: 0.03,
                cached: false,
                attempts: 1,
              },
            ],
          },
        };
      },
    });
    await check(fixed, "--fixer-model", "m/fixer");
    expect(seen).toEqual([{ fix: true, fixerModel: "m/fixer" }]);
    expect(fixed.err()).toContain("Writing fixes for the top findings · fixer up to $0.44");
    expect(fixed.err()).toContain("  1 finding, 1 with a fix to write");
    expect(fixed.out()).toContain(
      "     Fix (docs patch): Link the marine API from the docs root · docs-gap-3f2a1c9e-patch",
    );
    expect(fixed.out()).toContain("1 fix proposed, not verified.");
    expect(fixed.out()).toContain("measure them with shakedown verify");
    expect(fixed.out()).toContain(`Fixes: ${join(".shakedown", "checks")}`);

    const off = harness();
    await check(off, "--no-fix");
    expect(off.calls.session[0]?.fix).toBe(false);
    expect(off.out()).not.toContain("Fixes:");

    // With experiments: each fix's lift under it, and how many held up.
    const tally = (passed: number) => ({ passed, counted: 5, errors: 0, reached: 5, runIds: [] });
    const verifyFlags: boolean[] = [];
    const verified = harness({}, false, {
      runCheckSession: async (options) => {
        verifyFlags.push(options.verify);
        const outcome = await fixed.deps.runCheckSession(options);
        options.onEvent?.({ type: "verifying", verifyUsd: 1.1 });
        const base = session();
        return {
          ...outcome,
          check: { ...base, costUsd: { ...base.costUsd, verify: 0.055 } },
          experiments: {
            path: join(DIR, "experiments.json"),
            costUsd: 0.055,
            experiments: {
              schemaVersion: SCHEMA_VERSION,
              checkId: base.checkId,
              updatedAt: "2026-12-04T15:00:00.000Z",
              experiments: [],
            },
            records: [
              {
                status: "measured",
                experimentId: "20261204-140000-docs-gap-3f2a1c9e-patch",
                fixId: "docs-gap-3f2a1c9e-patch",
                findingId: gap.id,
                kind: "docs_patch",
                models: [HAIKU],
                repeats: 5,
                sameTasks: true,
                tasks: [{ taskId: "marine", baseline: tally(0), fix: tally(5) }],
                baseline: tally(0),
                fix: tally(5),
                lift: liftBetween(tally(0), tally(5)),
                outcome: "improved",
                reliable: true,
                costUsd: 0.055,
                startedAt: "2026-12-04T14:00:00.000Z",
                endedAt: "2026-12-04T14:10:00.000Z",
              },
            ],
          },
        };
      },
    });
    await check(verified);
    expect(verifyFlags).toEqual([true]);
    expect(verified.err()).toContain(
      "Measuring the fixes: their tasks with and without each · agents up to $1.10",
    );
    expect(verified.out()).toMatch(
      /Fix \(docs patch\): Link the marine API from the docs root · docs-gap-3f2a1c9e-patch\n {5}Lift \+100 pts \[\+\d+, \+100\] · 0\/5 → 5\/5 pass · holds across repeats/,
    );
    expect(verified.out()).toContain(
      "1 fix proposed · 1 measured · 1 with a lift that holds across repeats.",
    );
    expect(verified.out()).toContain("· experiments $0.0550");
    expect(verified.out()).toContain(`Experiments: ${join(".shakedown", "checks")}`);

    const noVerify = harness();
    await check(noVerify, "--no-verify");
    expect(noVerify.calls.session[0]?.verify).toBe(false);
  });

  it("puts the score first and the paths last, with the findings and how long it took between", () => {
    const score = {
      value: 56,
      counted: 9,
      passed: 5,
      guessed: 0,
      leftOut: { errors: 0, taskDefect: 0, environment: 0 },
      unclassified: 0,
      tasks: [],
      models: [],
    };
    const text = formatCheckSummary(session(), DIR, false, {
      analysis: {
        path: join(DIR, "analysis.json"),
        analysis: {
          schemaVersion: SCHEMA_VERSION,
          checkId: session().checkId,
          analyzedAt: "2026-12-04T13:00:00.000Z",
          classifierModel: "m/classifier",
          docsShown: true,
          costUsd: 0,
          summaries: [],
          classifications: [],
          findings: [],
          unreadable: [],
          score,
        },
      },
      fixes: { path: join(DIR, "fixes.json"), records: [] },
      durationMs: 754_000,
    });
    const lines = text.split("\n");
    expect(lines[2]).toBe("Shakedown Score 56/100 · 9 runs counted · 5 passed");
    expect(lines[3]).toBe("  ✓ current-temperature  2/2 pass · 1.0 docs page a run");
    // The analysis's own score and record line aren't repeated.
    expect(text.match(/Shakedown Score/g)).toHaveLength(1);
    expect(text).not.toContain(
      "Record: .shakedown/checks/20261204-120000-open-meteo-test-ab12/analysis.json",
    );
    expect(text).toContain("0 fixes proposed, not verified.");
    expect(text).toContain("Cost $0.6223 of $5 · tasks $0.6100 · agents $0.0123 · took 12m 34s");
    expect(lines.slice(-7)).toEqual([
      "Tasks: .shakedown/checks/20261204-120000-open-meteo-test-ab12/tasks (copy them into tasks/ to run them again with shakedown run)",
      "Record: .shakedown/checks/20261204-120000-open-meteo-test-ab12/check.json",
      "Analysis: .shakedown/checks/20261204-120000-open-meteo-test-ab12/analysis.json",
      "Fixes: .shakedown/checks/20261204-120000-open-meteo-test-ab12/fixes.json",
      "",
      "See every run, finding and fix in the dashboard: shakedown view",
      "",
    ]);
  });

  it("with --json prints only the saved records on stdout, and the exit code is the same", async () => {
    const h = harness();
    expect(await check(h, "--json", "--min-pass-rate", "0.9")).toBe(ExitCode.TasksFailed);
    const parsed = JSON.parse(h.out());
    expect(parsed).toMatchObject({
      schemaVersion: SCHEMA_VERSION,
      command: "check",
      ok: true,
      path: join(DIR, "check.json"),
      check: { checkId: session().checkId, passRate: 0.6 },
    });
    expect(parsed.durationMs).toBeGreaterThanOrEqual(0);
    expect(parsed.analysis).toBeUndefined();
    // Progress still goes to stderr.
    expect(h.err()).toContain("Running agents");
  });

  it("with --json prints a failure as JSON too", async () => {
    const noKey = harness({}, false, { resolveSecrets: () => [] });
    expect(await check(noKey, "--json")).toBe(ExitCode.EnvironmentError);
    expect(JSON.parse(noKey.out())).toEqual({
      schemaVersion: SCHEMA_VERSION,
      ok: false,
      durationMs: expect.any(Number),
      error: {
        code: "MISSING_SECRET",
        category: "environment",
        message: "not set: OPENROUTER_API_KEY",
        hint: expect.stringContaining("Add it to .env"),
      },
    });
    const bad = harness();
    expect(await check(bad, "--json", "--tasks", "nine")).toBe(ExitCode.UsageOrConfigError);
    expect(JSON.parse(bad.out()).error).toMatchObject({
      code: "INVALID_ARGUMENT",
      category: "usage",
    });
  });

  it("exits 1 below --min-pass-rate", async () => {
    expect(await check(harness(), "--min-pass-rate", "0.8")).toBe(ExitCode.TasksFailed);
  });
});

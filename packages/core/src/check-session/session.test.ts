import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CheckSessionSchema,
  type Generation,
  type HttpExchange,
  SCHEMA_VERSION,
  type ShakedownConfigInput,
  ShakedownConfigSchema,
  ShakedownError,
  type Verdict,
  type VerdictStatus,
} from "@shakedownhq/schemas";
import { afterEach, describe, expect, it } from "vitest";
import type { LoadedConfig } from "../config.js";
import type { RunGenerationOptions } from "../generate/generation.js";
import { writeTaskFolder } from "../generate/prove.js";
import { resolveHelper } from "../helper-model.js";
import { manifest } from "../judge/fixtures.test-helpers.js";
import {
  type FinishedRun,
  planRuns,
  type RunAllOptions,
  type RunAllResult,
} from "../orchestrator.js";
import { newRunId, RunStore } from "../run-store.js";
import { Secret } from "../secrets.js";
import { loadTask } from "../tasks.js";
import {
  type CheckSessionEvent,
  type RunCheckSessionOptions,
  runCheckSession,
  splitBudget,
  summarize,
} from "./session.js";

// The whole of `check` except Docker and models: a stand-in generation that
// writes task folders, and stand-in agent runs that save real run folders, so
// the docs-pages count reads the same files a real check reads.

const DOCS = "https://open-meteo.test/en/docs";
const modelKey = new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001");
const weatherKey = {
  secret: new Secret("WEATHER_API_KEY", "weather_test_0001"),
  hosts: ["api.open-meteo.test"],
  methods: "any" as const,
};
const secrets = [
  { secret: modelKey, hosts: ["openrouter.ai"], methods: "any" as const },
  weatherKey,
];

let work: string;
afterEach(() => rmSync(work, { recursive: true, force: true }));

function project(config: Partial<ShakedownConfigInput> = {}): LoadedConfig {
  work = mkdtempSync(join(tmpdir(), "shakedown-check-"));
  return {
    path: join(work, "shakedown.config.ts"),
    config: ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: "m/from-config" }],
      ...config,
    }),
    paths: { tasksDir: join(work, "tasks"), outDir: join(work, ".shakedown") },
    hash: "0".repeat(64),
  };
}

/** Writes the accepted tasks where it's told to, and reports them with a cost. */
function fakeGeneration(ids: string[], costUsd: number, calls: RunGenerationOptions[] = []) {
  return async (options: RunGenerationOptions) => {
    calls.push(options);
    const { tasksDir } = options;
    // Never fall back to the current folder: a check must say where its tasks go.
    if (tasksDir === undefined) throw new Error("runGeneration was given no tasksDir");
    const generation: Generation = {
      schemaVersion: SCHEMA_VERSION,
      generationId: "20261204-120000-open-meteo-test-ab12",
      startUrl: DOCS,
      model: "anthropic/claude-sonnet-5.5",
      requested: ids.length + 1,
      startedAt: "2026-12-04T12:00:00.000Z",
      endedAt: "2026-12-04T12:05:00.000Z",
      costUsd,
      pages: { read: 2, skipped: 0, discovery: "links", truncated: false },
      tasks: [
        ...ids.map((id) => ({
          title: `Title of ${id}`,
          status: "accepted" as const,
          stage: "prove" as const,
          taskId: id,
          docsPages: [],
          repaired: false,
          runIds: [],
          problems: [],
          taskDir: writeTaskFolder(tasksDir, {
            manifest: manifest({ id, title: `Title of ${id}` }),
            prompt: "Write index.js.\n",
          }),
        })),
        {
          title: "Dropped",
          status: "rejected" as const,
          stage: "generate" as const,
          docsPages: [],
          repaired: false,
          runIds: [],
          problems: ["- no command check"],
        },
      ],
    };
    return { generation, dir: join(options.loaded.paths.outDir, "generated", "g") };
  };
}

type Script = (
  taskId: string,
  repeat: number,
  arm?: "baseline" | "fix",
) => { status: VerdictStatus; pages: string[] };

/** Saves a run folder for every planned run, with the docs requests the script asks for. */
function fakeRunAll(script: Script, calls: RunAllOptions[] = [], costUsd = 0.01) {
  return async (options: RunAllOptions): Promise<RunAllResult> => {
    calls.push(options);
    const store = new RunStore(options.loaded.paths.outDir);
    const plan = planRuns(options.tasks, options.loaded.config, options.arms);
    const runs: FinishedRun[] = plan.map((run) => {
      const arm = run.arm?.experiment.arm;
      const { status, pages } = script(run.task.manifest.id, run.repeatIndex, arm);
      const runId = newRunId(run.task.manifest.id, run.repeatIndex, new Date(), arm);
      const writer = store.create({
        schemaVersion: SCHEMA_VERSION,
        runId,
        taskId: run.task.manifest.id,
        taskVersion: 1,
        taskHash: run.task.hash,
        agent: { name: "opencode", version: "1.19.6" },
        model: run.model,
        repeatIndex: run.repeatIndex,
        configHash: options.loaded.hash,
        shakedownVersion: "0.0.0",
        startedAt: "2026-12-04T12:10:00.000Z",
        ...(run.arm === undefined ? {} : { experiment: run.arm.experiment }),
      });
      const http = pages.map(
        (url, i): HttpExchange => ({
          id: String(i),
          startedAt: "2026-12-04T12:10:01.000Z",
          durationMs: 3,
          category: "target",
          request: { method: "GET", url, host: new URL(url).hostname, headers: {} },
          response: { status: 200, headers: {} },
        }),
      );
      writer.writeTrajectory([]);
      writer.writeHttp(http.map((h) => `${JSON.stringify(h)}\n`).join(""));
      const verdict: Verdict = {
        schemaVersion: SCHEMA_VERSION,
        runId,
        status,
        reasons: [],
        checks: [],
      };
      writer.finish({ endedAt: "2026-12-04T12:11:00.000Z", exitReason: "completed" }, verdict);
      options.onEvent?.({ type: "judging", runId });
      return {
        runId,
        run,
        exitReason: "completed",
        verdict,
        costUsd,
        judgeCostUsd: 0,
        durationMs: 1000,
      };
    });
    return {
      runs,
      skipped: 0,
      totalCostUsd: runs.length * costUsd,
      totalJudgeCostUsd: 0,
    };
  };
}

function options(
  loaded: LoadedConfig,
  extra: Partial<RunCheckSessionOptions> = {},
): RunCheckSessionOptions {
  return {
    startUrl: DOCS,
    loaded,
    helper: resolveHelper(loaded.config, secrets),
    secrets,
    budgetUsd: 5,
    models: [{ provider: "openrouter", id: "m/agent" }],
    repeats: 2,
    judge: false,
    analyze: false,
    fix: false,
    verify: false,
    ...extra,
  };
}

describe("runCheckSession with committed tasks (ADR 0076)", () => {
  it("runs them against the start URL, writing no tasks and calling no model first", async () => {
    const loaded = project();
    const committed = loadTask(
      writeTaskFolder(join(work, "committed"), {
        manifest: manifest({ id: "alpha", title: "Title of alpha" }),
        prompt: "Read https://open-meteo.test/en/docs first.\n",
      }),
    );
    const runCalls: RunAllOptions[] = [];
    const result = await runCheckSession(
      options(loaded, {
        startUrl: "https://preview.open-meteo.test/en/docs",
        tasks: [committed],
        runGeneration: async () => {
          throw new Error("no tasks should be written");
        },
        readDocs: async (url) =>
          ({
            startUrl: url,
            discovery: "links",
            truncated: false,
            pages: [],
            skipped: [],
          }) as never,
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] }), runCalls),
      }),
    );
    expect(runCalls[0]?.tasks.map((t) => [t.manifest.target.docsUrl, t.prompt])).toEqual([
      [
        "https://preview.open-meteo.test/en/docs",
        "Read https://preview.open-meteo.test/en/docs first.\n",
      ],
    ]);
    expect(result.check).toMatchObject({
      startUrl: "https://preview.open-meteo.test/en/docs",
      tasksAccepted: 1,
      costUsd: { generation: 0 },
      passRate: 1,
    });
  });
});

describe("runCheckSession and prompt leaks (ADR 0077)", () => {
  it("puts what a committed task's prompt gives away in its summary", async () => {
    const loaded = project();
    const committed = loadTask(
      writeTaskFolder(join(work, "committed"), {
        manifest: manifest({ id: "alpha", docsPages: ["https://open-meteo.test/en/docs"] }),
        prompt: "Print temperature_2m and the current temperature.\n",
      }),
    );
    const result = await runCheckSession(
      options(loaded, {
        startUrl: "https://preview.open-meteo.test/en/docs",
        tasks: [committed],
        readDocs: async (url) =>
          ({
            startUrl: url,
            discovery: "links",
            truncated: false,
            pages: [{ url, markdown: "Ask for `temperature_2m` in `current`." }],
            skipped: [],
          }) as never,
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] })),
      }),
    );
    expect(result.check.tasks[0]?.promptLeaks).toEqual(["temperature_2m"]);
    expect(CheckSessionSchema.parse(result.check)).toEqual(result.check);
  });
});

/** A fixer stand-in: an AGENTS.md for any finding, at $0.03. */
const agentsFixer: RunCheckSessionOptions["createFixer"] = () => async (input) => ({
  status: "proposed",
  id: `${input.finding.id}-agents`,
  findingId: input.finding.id,
  change: { kind: "agents_file", path: "AGENTS.md", content: "Read the docs.\n" },
  verifiable: true,
  summary: "Say where the docs are",
  rationale: "Stand-in.",
  evidence: ["R1.S1"],
  unknownCitations: [],
  model: "m/fixer",
  costUsd: 0.03,
  cached: false,
  attempts: 1,
});

/** A classifier stand-in: every failure is a docs gap on the docs root, at $0.02. */
const gapClassifier: RunCheckSessionOptions["createClassifier"] = () => async (input) => ({
  status: "classified",
  runId: input.summary.runId,
  taskId: input.summary.taskId,
  category: "docs_gap",
  confidence: "medium",
  source: "model",
  model: "m/classifier",
  rootCause: "The docs don't say it.",
  explanation: "Stand-in.",
  evidence: [],
  docsPage: "https://open-meteo.test/en/docs",
  unknownCitations: [],
  costUsd: 0.02,
  cached: false,
});

describe("runCheckSession", () => {
  it("writes tasks into its own folder, runs agents on them, and sums up each task", async () => {
    const loaded = project();
    const genCalls: RunGenerationOptions[] = [];
    const runCalls: RunAllOptions[] = [];
    const events: CheckSessionEvent[] = [];
    const doc = (page: string) => `https://open-meteo.test/en/docs${page}`;
    const { check, dir } = await runCheckSession(
      options(loaded, {
        count: 2,
        maxPages: 9,
        concurrency: 3,
        generatorModel: "m/writer",
        onEvent: (e) => events.push(e),
        runGeneration: fakeGeneration(["alpha", "beta"], 0.5, genCalls),
        runAll: fakeRunAll(
          (taskId, repeat) =>
            taskId === "alpha"
              ? { status: "pass", pages: repeat === 0 ? [doc(""), doc("/a")] : [] }
              : repeat === 0
                ? { status: "fail", pages: [doc("/b")] }
                : { status: "error", pages: [] },
          runCalls,
        ),
      }),
    );

    // Tasks go to the check's folder; the project's tasks folder is left alone.
    expect(dir).toBe(join(loaded.paths.outDir, "checks", check.checkId));
    expect(genCalls[0]).toMatchObject({
      startUrl: DOCS,
      tasksDir: join(dir, "tasks"),
      model: "m/writer",
      count: 2,
      maxPages: 9,
      concurrency: 3,
    });
    expect(genCalls[0]?.keys).toEqual([weatherKey]);
    expect(genCalls[0]?.llm.maxUsd).toBe(5);
    expect(existsSync(loaded.paths.tasksDir)).toBe(false);

    // The agents get the check's models and repeats, and what's left of the budget.
    const [runOptions] = runCalls;
    expect(runOptions?.tasks.map((t) => [t.manifest.id, t.dir])).toEqual([
      ["alpha", join(dir, "tasks", "alpha")],
      ["beta", join(dir, "tasks", "beta")],
    ]);
    expect(runOptions?.loaded.config.models).toEqual([{ provider: "openrouter", id: "m/agent" }]);
    expect(runOptions?.loaded.config.repeats).toBe(2);
    expect(runOptions?.loaded.config.budget).toEqual({ maxUsdTotal: 4.5, maxUsdPerRun: 2 });
    // So a stop names the $5 the user set, not only the agents' $4.5 (ADR 0085).
    expect(runOptions?.wholeBudgetUsd).toBe(5);
    expect(runOptions?.judge).toBeUndefined();
    expect(runOptions?.secrets).toEqual(secrets);
    expect(runOptions?.concurrency).toBe(3);
    expect(loaded.config.repeats).toBe(1);

    expect(check.tasks).toEqual([
      {
        taskId: "alpha",
        title: "Title of alpha",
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
        taskId: "beta",
        title: "Title of beta",
        runs: 2,
        pass: 0,
        fail: 1,
        incomplete: 0,
        error: 1,
        passRate: 0,
        docsPagesRead: 1,
        passedWithoutDocs: 0,
      },
    ]);
    // Over every run that didn't error: 2 passes of 3, (2 + 0 + 1) / 3 pages.
    expect(check.passRate).toBeCloseTo(2 / 3, 10);
    expect(check.docsPagesRead).toBe(1);
    expect(check.passedWithoutDocs).toBe(1);
    expect(check.runs.map((r) => [r.taskId, r.status, r.docsPagesRead])).toEqual([
      ["alpha", "pass", 2],
      ["alpha", "pass", 0],
      ["beta", "fail", 1],
      ["beta", "error", 0],
    ]);
    expect(check).toMatchObject({
      startUrl: DOCS,
      generationId: "20261204-120000-open-meteo-test-ab12",
      tasksRequested: 3,
      tasksAccepted: 2,
      repeats: 2,
      judge: false,
      budgetUsd: 5,
      skippedRuns: 0,
    });
    expect(check.costUsd.generation).toBe(0.5);
    expect(check.costUsd.agents).toBeCloseTo(0.04, 10);
    expect(check.costUsd.total).toBeCloseTo(0.54, 10);

    expect(
      CheckSessionSchema.parse(JSON.parse(readFileSync(join(dir, "check.json"), "utf8"))),
    ).toEqual(check);
    expect(events.map((e) => e.type)).toContain("running");
    expect(events.find((e) => e.type === "running")).toEqual({
      type: "running",
      tasks: 2,
      runs: 4,
      agentsUsd: 4.5,
      judgeUsd: 0,
    });
    expect(events.filter((e) => e.type === "run")).toHaveLength(4);
  });

  it("lists the tasks its writer couldn't prove from the docs in check.json (ADR 0079)", async () => {
    const loaded = project();
    const base = fakeGeneration(["alpha"], 0.5);
    const { check } = await runCheckSession(
      options(loaded, {
        runGeneration: async (o) => {
          const result = await base(o);
          result.generation.tasks.push({
            title: "Pay an order",
            status: "rejected",
            stage: "prove",
            taskId: "pay-an-order",
            docsPages: [DOCS],
            repaired: true,
            runIds: [],
            problems: ["- the reference solution failed"],
          });
          return result;
        },
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] })),
      }),
    );
    expect(check.tasksAccepted).toBe(1);
    // The idea dropped before it was written isn't one: nothing ran.
    expect(check.unproved).toEqual([
      { taskId: "pay-an-order", title: "Pay an order", docsPages: [DOCS] },
    ]);
  });

  it("gives the judge its own share of what's left, from the config's judge model", async () => {
    const loaded = project({ judge: { model: "m/judge", maxUsd: 0.5 } });
    const runCalls: RunAllOptions[] = [];
    const judges: Array<{ model: string; maxUsd: number }> = [];
    const judge = async () => ({
      status: "skipped" as const,
      model: "m/judge",
      reason: "stand-in",
    });
    await runCheckSession(
      options(loaded, {
        judge: true,
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] }), runCalls),
        createJudge: ({ llm, model }) => {
          judges.push({ model, maxUsd: llm.maxUsd });
          return judge;
        },
      }),
    );
    // $4 left: the judge's quarter would be $1, but the config caps it at $0.50.
    expect(judges).toEqual([{ model: "m/judge", maxUsd: 0.5 }]);
    expect(runCalls[0]?.judge).toBe(judge);
    expect(runCalls[0]?.loaded.config.budget.maxUsdTotal).toBe(3.5);
  });

  it("uses the default judge model when the config has no judge section", async () => {
    const loaded = project();
    const judges: Array<{ model: string; maxUsd: number }> = [];
    await runCheckSession(
      options(loaded, {
        judge: true,
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] })),
        createJudge: ({ llm, model }) => {
          judges.push({ model, maxUsd: llm.maxUsd });
          return async () => ({ status: "skipped" as const, model, reason: "stand-in" });
        },
      }),
    );
    expect(judges).toEqual([{ model: "anthropic/claude-sonnet-5.5", maxUsd: 1 }]);
  });

  it("analyses the runs at the end with its share, and adds the cost to check.json", async () => {
    const loaded = project();
    const classifiers: Array<{ model: string | undefined; maxUsd: number | undefined }> = [];
    const events: CheckSessionEvent[] = [];
    const { check, dir, analysis } = await runCheckSession(
      options(loaded, {
        analyze: true,
        classifierModel: "m/classifier",
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: fakeRunAll((_task, repeat) => ({
          status: repeat === 0 ? "fail" : "pass",
          pages: [],
        })),
        createClassifier: ({ llm, model }) => {
          classifiers.push({ model, maxUsd: llm?.maxUsd });
          return async (input) => ({
            status: "classified",
            runId: input.summary.runId,
            taskId: input.summary.taskId,
            category: "docs_gap",
            confidence: "medium",
            source: "model",
            model: "m/classifier",
            rootCause: "The docs don't say it.",
            explanation: "Stand-in.",
            evidence: [],
            docsPage: "https://open-meteo.test/en/docs",
            unknownCitations: [],
            costUsd: 0.02,
            cached: false,
          });
        },
        onEvent: (e) => events.push(e),
      }),
    );
    // $4 left after the tasks: a tenth for the classifier, the rest for the agents.
    expect(classifiers).toEqual([{ model: "m/classifier", maxUsd: 0.4 }]);
    expect(events).toContainEqual({ type: "analyzing", analysisUsd: 0.4, failedRuns: 1 });
    expect(analysis?.analysis).toMatchObject({
      classifierModel: "m/classifier",
      costUsd: 0.02,
      summaries: [{ status: "fail" }, { status: "pass" }],
      findings: [
        { category: "docs_gap", tasks: [{ taskId: "alpha", failedRuns: 1, totalRuns: 2 }] },
      ],
    });
    expect(analysis?.path).toBe(join(dir, "analysis.json"));
    expect(check.costUsd).toMatchObject({ agents: 0.02, analysis: 0.02 });
    expect(check.costUsd.total).toBeCloseTo(1.04);
    const saved = CheckSessionSchema.parse(
      JSON.parse(readFileSync(join(dir, "check.json"), "utf8")),
    );
    expect(saved.costUsd.analysis).toBe(0.02);
  });

  it("writes fixes for the top findings with its share, and adds the cost to check.json", async () => {
    const loaded = project();
    const fixers: Array<{ model: string | undefined; maxUsd: number }> = [];
    const events: CheckSessionEvent[] = [];
    const { check, dir, fixes } = await runCheckSession(
      options(loaded, {
        analyze: true,
        fix: true,
        fixerModel: "m/fixer",
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: fakeRunAll((_task, repeat) => ({
          status: repeat === 0 ? "fail" : "pass",
          pages: [],
        })),
        createClassifier: gapClassifier,
        createFixer: ({ llm, model }) => {
          fixers.push({ model, maxUsd: llm.maxUsd });
          return async (input) => ({
            status: "proposed",
            id: `${input.finding.id}-agents`,
            findingId: input.finding.id,
            change: { kind: "agents_file", path: "AGENTS.md", content: "Read the docs.\n" },
            verifiable: true,
            summary: "Say where the docs are",
            rationale: "Stand-in.",
            evidence: ["R1.S1"],
            unknownCitations: [],
            model: "m/fixer",
            costUsd: 0.03,
            cached: false,
            attempts: 1,
          });
        },
        onEvent: (e) => events.push(e),
      }),
    );
    // $4 left after the tasks: a tenth for the classifier, a tenth for the fixer.
    expect(fixers).toEqual([{ model: "m/fixer", maxUsd: 0.4 }]);
    expect(events).toContainEqual({ type: "fixing", fixUsd: 0.4 });
    expect(fixes?.records).toMatchObject([
      { status: "proposed", summary: "Say where the docs are" },
    ]);
    expect(fixes?.path).toBe(join(dir, "fixes.json"));
    expect(existsSync(join(dir, "fixes.json"))).toBe(true);
    expect(check.costUsd).toMatchObject({ agents: 0.02, analysis: 0.02, fixes: 0.03 });
    expect(check.costUsd.total).toBeCloseTo(1.07);
    const saved = CheckSessionSchema.parse(
      JSON.parse(readFileSync(join(dir, "check.json"), "utf8")),
    );
    expect(saved.costUsd.fixes).toBe(0.03);
  });

  it("measures each proposed fix's lift with a quarter, after the fixes, and adds the cost to check.json", async () => {
    const loaded = project();
    const calls: RunAllOptions[] = [];
    const events: CheckSessionEvent[] = [];
    const { check, dir, experiments } = await runCheckSession(
      options(loaded, {
        analyze: true,
        fix: true,
        verify: true,
        verifyRepeats: 2,
        runGeneration: fakeGeneration(["alpha"], 1),
        // The check's runs: one fails. The experiment: the fix arm passes, the baseline doesn't.
        runAll: fakeRunAll(
          (_task, repeat, arm) => ({
            status:
              arm === undefined
                ? repeat === 0
                  ? "fail"
                  : "pass"
                : arm === "fix"
                  ? "pass"
                  : "fail",
            pages: [],
          }),
          calls,
        ),
        createClassifier: gapClassifier,
        createFixer: agentsFixer,
        onEvent: (e) => events.push(e),
      }),
    );
    // $4 left after the tasks: the agents get $2.20, the experiments a quarter.
    expect(calls).toHaveLength(2);
    expect(calls[0]?.loaded.config.budget.maxUsdTotal).toBeCloseTo(2.2);
    expect(calls[0]?.arms).toBeUndefined();
    expect(calls[1]?.loaded.config.budget.maxUsdTotal).toBe(1);
    expect(calls[1]?.arms?.map((a) => a.experiment.arm)).toEqual(["baseline", "fix"]);
    expect(events).toContainEqual({ type: "verifying", verifyUsd: 1 });
    expect(experiments?.records).toMatchObject([
      {
        status: "measured",
        repeats: 2,
        baseline: { passed: 0, counted: 2 },
        fix: { passed: 2, counted: 2 },
      },
    ]);
    expect(existsSync(join(dir, "experiments.json"))).toBe(true);
    // 4 experiment runs at $0.01.
    expect(check.costUsd.verify).toBeCloseTo(0.04);
    expect(check.costUsd.total).toBeCloseTo(1.11);
    const saved = CheckSessionSchema.parse(
      JSON.parse(readFileSync(join(dir, "check.json"), "utf8")),
    );
    expect(saved.costUsd.verify).toBeCloseTo(0.04);
  });

  it("runs no experiment when asked not to", async () => {
    const calls: RunAllOptions[] = [];
    const { experiments, check, dir } = await runCheckSession(
      options(project(), {
        analyze: true,
        fix: true,
        verify: false,
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: fakeRunAll(() => ({ status: "fail", pages: [] }), calls),
        createClassifier: gapClassifier,
        createFixer: agentsFixer,
      }),
    );
    expect(calls).toHaveLength(1);
    expect(experiments).toBeUndefined();
    expect(check.costUsd.verify).toBeUndefined();
    expect(existsSync(join(dir, "experiments.json"))).toBe(false);
  });

  it("writes no fixes when nothing was found, or when asked not to", async () => {
    const created: unknown[] = [];
    const createFixer: RunCheckSessionOptions["createFixer"] = () => {
      created.push(1);
      return async () => {
        throw new Error("not called");
      };
    };
    const allPass = await runCheckSession(
      options(project(), {
        analyze: true,
        fix: true,
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] })),
        createClassifier: gapClassifier,
        createFixer,
      }),
    );
    expect(allPass.fixes).toBeUndefined();
    const off = await runCheckSession(
      options(project(), {
        analyze: true,
        fix: false,
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: fakeRunAll(() => ({ status: "fail", pages: [] })),
        createClassifier: gapClassifier,
        createFixer,
      }),
    );
    expect(off.fixes).toBeUndefined();
    expect(off.check.costUsd.fixes).toBeUndefined();
    expect(existsSync(join(off.dir, "fixes.json"))).toBe(false);
    expect(created).toEqual([]);
  });

  it("skips analysis when no run happened", async () => {
    const loaded = project();
    const llms: unknown[] = [];
    const { analysis, dir } = await runCheckSession(
      options(loaded, {
        analyze: true,
        budgetUsd: 1,
        // The tasks spent the whole budget, so no agent ran.
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: fakeRunAll(() => ({ status: "fail", pages: [] })),
        createClassifier: ({ llm }) => {
          llms.push(llm);
          return async () => {
            throw new Error("not called");
          };
        },
      }),
    );
    expect(llms).toEqual([]);
    expect(analysis).toBeUndefined();
    expect(existsSync(join(dir, "analysis.json"))).toBe(false);
  });

  it("doesn't analyse when asked not to", async () => {
    const loaded = project();
    const { dir, analysis, check } = await runCheckSession(
      options(loaded, {
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: fakeRunAll(() => ({ status: "fail", pages: [] })),
      }),
    );
    expect(analysis).toBeUndefined();
    expect(existsSync(join(dir, "analysis.json"))).toBe(false);
    expect(check.costUsd.analysis).toBeUndefined();
  });

  it("runs nothing when no task survived", async () => {
    const loaded = project();
    const runCalls: RunAllOptions[] = [];
    const { check } = await runCheckSession(
      options(loaded, {
        runGeneration: fakeGeneration([], 0.3),
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] }), runCalls),
      }),
    );
    expect(runCalls).toEqual([]);
    expect(check).toMatchObject({
      tasksAccepted: 0,
      runs: [],
      tasks: [],
      passRate: null,
      docsPagesRead: null,
      skippedRuns: 0,
    });
    expect(check.stopReason).toBeUndefined();
  });

  it("runs nothing, and says why, when writing the tasks spent the budget", async () => {
    const loaded = project();
    const runCalls: RunAllOptions[] = [];
    const { check } = await runCheckSession(
      options(loaded, {
        budgetUsd: 1,
        runGeneration: fakeGeneration(["alpha", "beta"], 1.02),
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] }), runCalls),
      }),
    );
    expect(runCalls).toEqual([]);
    expect(check.skippedRuns).toBe(4);
    expect(check.stopReason).toBe("the budget of $1 was spent writing the tasks ($1.0200)");
  });

  it("refuses a start URL it can't read as http(s), before anything else", async () => {
    const loaded = project();
    const genCalls: RunGenerationOptions[] = [];
    for (const startUrl of ["https://exa mple.com/docs", "https://", "ftp://example.com/docs"]) {
      await expect(
        runCheckSession(
          options(loaded, { startUrl, runGeneration: fakeGeneration([], 0, genCalls) }),
        ),
      ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    }
    expect(genCalls).toEqual([]);
  });

  it("leaves no check folder behind when the docs can't be read", async () => {
    const loaded = project();
    await expect(
      runCheckSession(
        options(loaded, {
          runGeneration: async () => {
            throw new ShakedownError("DOCS_UNREADABLE", "no docs page could be read");
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "DOCS_UNREADABLE" });
    expect(existsSync(join(loaded.paths.outDir, "checks"))).toBe(false);
  });
});

describe("runCheckSession with an AbortSignal", () => {
  it("passes the signal to generation and the runs", async () => {
    const loaded = project();
    const controller = new AbortController();
    const generations: RunGenerationOptions[] = [];
    const runs: RunAllOptions[] = [];
    await runCheckSession(
      options(loaded, {
        signal: controller.signal,
        runGeneration: fakeGeneration(["alpha"], 1, generations),
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] }), runs),
      }),
    );
    expect(generations[0]?.signal).toBe(controller.signal);
    expect(runs[0]?.signal).toBe(controller.signal);
  });

  it("starts nothing when already aborted", async () => {
    const loaded = project();
    const generations: RunGenerationOptions[] = [];
    const error = await runCheckSession(
      options(loaded, {
        signal: AbortSignal.abort(),
        runGeneration: fakeGeneration(["alpha"], 1, generations),
      }),
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "ABORTED" });
    expect(generations).toHaveLength(0);
  });

  it("runs no agents once aborted while writing tasks", async () => {
    const loaded = project();
    const controller = new AbortController();
    const write = fakeGeneration(["alpha"], 1);
    const runs: RunAllOptions[] = [];
    const error = await runCheckSession(
      options(loaded, {
        signal: controller.signal,
        runGeneration: async (o) => {
          const result = await write(o);
          controller.abort();
          return result;
        },
        runAll: fakeRunAll(() => ({ status: "pass", pages: [] }), runs),
      }),
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "ABORTED" });
    expect(runs).toHaveLength(0);
  });

  it("analyses nothing once aborted during the runs", async () => {
    const loaded = project();
    const controller = new AbortController();
    const run = fakeRunAll(() => ({ status: "fail", pages: [] }));
    let classified = 0;
    const error = await runCheckSession(
      options(loaded, {
        signal: controller.signal,
        analyze: true,
        runGeneration: fakeGeneration(["alpha"], 1),
        runAll: async (o) => {
          const result = await run(o);
          controller.abort();
          return result;
        },
        createClassifier: (deps) => {
          const classify = gapClassifier?.(deps);
          return async (input) => {
            classified++;
            if (classify === undefined) throw new Error("no classifier");
            return classify(input);
          };
        },
      }),
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "ABORTED" });
    expect(classified).toBe(0);
  });
});

describe("splitBudget", () => {
  it("gives the agents what's left, less the judge's quarter when it's on", () => {
    const base = { totalUsd: 5, generationUsd: 1, agentsLimitUsd: 10, fix: false, verify: false };
    expect(splitBudget({ ...base, judge: false, analyze: false })).toEqual({
      agentsUsd: 4,
      judgeUsd: 0,
      analysisUsd: 0,
      fixUsd: 0,
      verifyUsd: 0,
    });
    expect(splitBudget({ ...base, judge: true, analyze: false })).toEqual({
      agentsUsd: 3,
      judgeUsd: 1,
      analysisUsd: 0,
      fixUsd: 0,
      verifyUsd: 0,
    });
  });

  it("gives the classifier a tenth of what's left when analysis is on", () => {
    const base = { totalUsd: 5, generationUsd: 1, agentsLimitUsd: 10, fix: false, verify: false };
    expect(splitBudget({ ...base, judge: false, analyze: true })).toEqual({
      agentsUsd: 3.6,
      judgeUsd: 0,
      analysisUsd: 0.4,
      fixUsd: 0,
      verifyUsd: 0,
    });
    expect(splitBudget({ ...base, judge: true, analyze: true })).toEqual({
      agentsUsd: 2.6,
      judgeUsd: 1,
      analysisUsd: 0.4,
      fixUsd: 0,
      verifyUsd: 0,
    });
  });

  it("gives the fixer another tenth when fixes are on, and none without an analysis", () => {
    const base = {
      totalUsd: 5,
      generationUsd: 1,
      agentsLimitUsd: 10,
      judge: false,
      verify: false,
    };
    const both = splitBudget({ ...base, analyze: true, fix: true });
    expect(both).toMatchObject({ judgeUsd: 0, analysisUsd: 0.4, fixUsd: 0.4 });
    expect(both.agentsUsd).toBeCloseTo(3.2);
    expect(splitBudget({ ...base, analyze: false, fix: true })).toEqual({
      agentsUsd: 4,
      judgeUsd: 0,
      analysisUsd: 0,
      fixUsd: 0,
      verifyUsd: 0,
    });
  });

  it("gives the experiments a quarter when verifying is on, and none without fixes", () => {
    const base = { totalUsd: 5, generationUsd: 1, agentsLimitUsd: 10, judge: false, analyze: true };
    const all = splitBudget({ ...base, fix: true, verify: true });
    expect(all).toMatchObject({ analysisUsd: 0.4, fixUsd: 0.4, verifyUsd: 1 });
    expect(all.agentsUsd).toBeCloseTo(2.2);
    expect(splitBudget({ ...base, fix: false, verify: true }).verifyUsd).toBe(0);
    expect(splitBudget({ ...base, fix: true, verify: false }).verifyUsd).toBe(0);
  });

  it("keeps the config's limits, and never goes below nothing", () => {
    expect(
      splitBudget({
        totalUsd: 5,
        generationUsd: 1,
        judge: true,
        analyze: false,
        fix: false,
        verify: true,
        agentsLimitUsd: 2,
        judgeLimitUsd: 0.2,
      }),
    ).toEqual({ agentsUsd: 2, judgeUsd: 0.2, analysisUsd: 0, fixUsd: 0, verifyUsd: 0 });
    expect(
      splitBudget({
        totalUsd: 1,
        generationUsd: 1.5,
        judge: true,
        analyze: true,
        fix: true,
        verify: true,
        agentsLimitUsd: 10,
      }),
    ).toEqual({ agentsUsd: 0, judgeUsd: 0, analysisUsd: 0, fixUsd: 0, verifyUsd: 0 });
  });
});

describe("summarize", () => {
  const run = (status: VerdictStatus, docsPagesRead: number) => ({
    runId: "r",
    taskId: "alpha",
    model: { provider: "openrouter" as const, id: "m" },
    status,
    docsPagesRead,
  });

  it("leaves infrastructure errors out of the pass rate and the docs average", () => {
    expect(
      summarize([run("pass", 0), run("fail", 4), run("incomplete", 2), run("error", 9)]),
    ).toEqual({ passRate: 1 / 3, docsPagesRead: 2, passedWithoutDocs: 1 });
  });

  it("has no rate when every run errored", () => {
    expect(summarize([run("error", 3)])).toEqual({
      passRate: null,
      docsPagesRead: null,
      passedWithoutDocs: 0,
    });
  });
});

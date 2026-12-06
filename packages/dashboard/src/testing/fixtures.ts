import type {
  CheckAnalysis,
  CheckExperiments,
  CheckFixes,
  CheckSession,
  Finding,
  ReportBundle,
  ReportListing,
  ReportTask,
  RunClassification,
  RunDetail,
  ShareBundle,
} from "@shakedown-dev/schemas";

// A small, valid report bundle for tests: two tasks, two models, two repeats.
// `bundle.test.ts`-style checks parse it with the real schema, so it can't
// drift from what `shakedown view` serves.

export const CHECK_ID = "20261204-160102-open-meteo-com-7c1e";

const haiku = { provider: "openrouter", id: "anthropic/claude-haiku-5.5" } as const;
const nano = { provider: "openrouter", id: "openai/gpt-4.1-nano" } as const;

function run(
  n: number,
  taskId: string,
  model: typeof haiku | typeof nano,
  status: CheckSession["runs"][number]["status"],
) {
  return { runId: `run-${n}`, taskId, model, status, docsPagesRead: 2 };
}

export function check(overrides: Partial<CheckSession> = {}): CheckSession {
  return {
    schemaVersion: 1,
    checkId: CHECK_ID,
    startUrl: "https://open-meteo.com/en/docs",
    startedAt: "2026-12-04T16:01:02.000Z",
    endedAt: "2026-12-04T16:02:07.000Z",
    generationId: "20261204-155900-open-meteo-com-aa11",
    tasksRequested: 2,
    tasksAccepted: 2,
    models: [haiku, nano],
    repeats: 2,
    judge: false,
    budgetUsd: 2,
    costUsd: { generation: 0.012, agents: 0.0301, judge: 0, total: 0.0421 },
    runs: [
      run(1, "hourly-forecast", haiku, "pass"),
      run(2, "hourly-forecast", haiku, "pass"),
      run(3, "hourly-forecast", nano, "pass"),
      run(4, "hourly-forecast", nano, "fail"),
      run(5, "air-quality", haiku, "pass"),
      run(6, "air-quality", haiku, "fail"),
      run(7, "air-quality", nano, "fail"),
      run(8, "air-quality", nano, "error"),
    ],
    tasks: [
      {
        taskId: "hourly-forecast",
        title: "Print tomorrow's hourly temperature for Berlin",
        runs: 4,
        pass: 3,
        fail: 1,
        incomplete: 0,
        error: 0,
        passRate: 0.75,
        docsPagesRead: 2,
        passedWithoutDocs: 0,
      },
      {
        taskId: "air-quality",
        title: "Show today's air quality index",
        runs: 4,
        pass: 1,
        fail: 2,
        incomplete: 0,
        error: 1,
        passRate: 1 / 3,
        docsPagesRead: 1.5,
        passedWithoutDocs: 1,
      },
    ],
    passRate: 4 / 7,
    docsPagesRead: 1.8,
    passedWithoutDocs: 1,
    skippedRuns: 0,
    ...overrides,
  };
}

export function task(id: string, title: string): ReportTask {
  return {
    manifest: {
      id,
      title,
      version: 1,
      target: { docsUrl: "https://open-meteo.com/en/docs" },
      difficulty: "easy",
      timeoutSec: 300,
      maxSteps: 50,
      tags: [],
      hosts: ["api.open-meteo.com"],
      docsPages: ["https://open-meteo.com/en/docs"],
      checks: [
        {
          id: "script-exists",
          description: "forecast.mjs exists.",
          type: "fileExists",
          path: "forecast.mjs",
        },
        {
          id: "api-called",
          description: "The agent called the forecast endpoint.",
          type: "httpRequestMade",
          host: "api.open-meteo.com",
          method: "GET",
          pathPattern: "^/v1/forecast",
          status: 200,
        },
      ],
      rubric: [{ id: "uses-units", criterion: "Temperatures are printed in °C." }],
    },
    prompt: `Write forecast.mjs for ${title.toLowerCase()}.`,
  };
}

export function analysis(score: CheckAnalysis["score"]): CheckAnalysis {
  return {
    schemaVersion: 1,
    checkId: CHECK_ID,
    analyzedAt: "2026-12-04T16:03:00.000Z",
    classifierModel: "anthropic/claude-sonnet-5.5",
    docsShown: true,
    costUsd: 0.004,
    summaries: [],
    classifications: [CLASSIFICATION],
    findings: [FINDING, TASK_FINDING],
    unreadable: [],
    ...(score === undefined ? {} : { score }),
  };
}

export const SCORE: NonNullable<CheckAnalysis["score"]> = {
  value: 54,
  counted: 7,
  passed: 4,
  guessed: 1,
  leftOut: { errors: 1, taskDefect: 0, environment: 0 },
  unclassified: 0,
  tasks: [
    { taskId: "hourly-forecast", value: 69, counted: 4 },
    { taskId: "air-quality", value: 33, counted: 3 },
  ],
  models: [
    { model: "openrouter/anthropic/claude-haiku-5.5", value: 75, counted: 4 },
    { model: "openrouter/openai/gpt-4.1-nano", value: 33, counted: 3 },
  ],
};

export function bundle(overrides: Partial<ReportBundle> = {}): ReportBundle {
  return {
    schemaVersion: 1,
    checkId: CHECK_ID,
    check: check(),
    tasks: [
      task("air-quality", "Show today's air quality index"),
      task("hourly-forecast", "Print tomorrow's hourly temperature for Berlin"),
    ],
    analysis: analysis(SCORE),
    fixes: fixes(),
    experiments: experiments(),
    outdatedExperiments: [],
    problems: [],
    ...overrides,
  };
}

export function listing(): ReportListing[] {
  return [
    // Newest first, as the API sends them.
    {
      checkId: "20261205-090000-open-meteo-com-later",
      startUrl: "https://open-meteo.com/en/docs",
      startedAt: "2026-12-05T09:00:00.000Z",
      score: 90,
    },
    {
      checkId: CHECK_ID,
      startUrl: "https://open-meteo.com/en/docs",
      startedAt: "2026-12-04T16:01:02.000Z",
      score: 54,
      passRate: 4 / 7,
    },
    {
      checkId: "20261204-120000-stripe-com-0001",
      startUrl: "https://docs.stripe.com",
      startedAt: "2026-12-04T12:00:00.000Z",
      score: 10,
    },
    {
      checkId: "20261203-120000-open-meteo-com-0002",
      startUrl: "https://open-meteo.com/en/docs/air",
      startedAt: "2026-12-03T12:00:00.000Z",
      score: null,
      passRate: 0.25,
    },
    { checkId: "20261202-120000-open-meteo-com-0003", problem: "check.json is damaged" },
  ];
}

/** The analysis's explanation of run-6, a failed air-quality run. */
export const CLASSIFICATION: Extract<RunClassification, { status: "classified" }> = {
  status: "classified",
  runId: "run-6",
  taskId: "air-quality",
  category: "docs_gap",
  confidence: "high",
  source: "model",
  model: "anthropic/claude-sonnet-5.5",
  rootCause: "The docs don't say air quality is served from its own host.",
  explanation:
    "The agent called the forecast host at H1 and got a 404 (S5). Nothing in P1 names air-quality-api.open-meteo.com.",
  evidence: ["S5", "H1", "P1"],
  docsPage: "https://open-meteo.com/en/docs/air-quality-api",
  failureStep: 5,
  unknownCitations: [],
  costUsd: 0.001,
  cached: false,
};

const HASH = "a".repeat(64);
const AT = (s: number) => new Date(Date.parse("2026-12-04T16:01:10.000Z") + s * 1000).toISOString();
const preview = (text: string) => ({ text, totalBytes: text.length, truncated: false });

/** Run-6 as `/api/runs/run-6` serves it: one of every kind of step and request. */
export function runDetail(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    schemaVersion: 1,
    runId: "run-6",
    meta: {
      schemaVersion: 1,
      runId: "run-6",
      taskId: "air-quality",
      taskVersion: 1,
      taskHash: HASH,
      agent: { name: "opencode", version: "1.4.0" },
      model: haiku,
      repeatIndex: 1,
      configHash: HASH,
      shakedownVersion: "0.4.0",
      startedAt: AT(0),
      endedAt: AT(75),
      exitReason: "completed",
    },
    verdict: {
      schemaVersion: 1,
      runId: "run-6",
      status: "fail",
      reasons: ["Failed: The agent called the forecast endpoint."],
      checks: [
        {
          checkId: "script-exists",
          status: "pass",
          evidence: "forecast.mjs exists.",
          durationMs: 40,
        },
        {
          checkId: "api-called",
          status: "fail",
          evidence: "None of 1 requests to api.open-meteo.com matched: GET /v1/air-quality → 404.",
          durationMs: 3,
        },
      ],
    },
    trajectory: [
      { index: 0, at: AT(0), kind: "message", role: "user", text: "Write forecast.mjs." },
      {
        index: 1,
        at: AT(2),
        kind: "reasoning",
        text: "The air quality endpoint is probably /v1/air-quality.",
      },
      {
        index: 2,
        at: AT(3),
        kind: "tool_call",
        callId: "c1",
        tool: "read",
        input: { filePath: "forecast.mjs" },
      },
      {
        index: 3,
        at: AT(3),
        kind: "tool_result",
        callId: "c1",
        output: preview("File not found"),
        isError: true,
      },
      { index: 4, at: AT(4), kind: "usage", inputTokens: 1200, outputTokens: 300, costUsd: 0.002 },
      {
        index: 5,
        at: AT(20),
        kind: "shell",
        callId: "c2",
        command: "node forecast.mjs",
        exitCode: 1,
        output: preview("Error: 404 Not Found"),
      },
      {
        index: 6,
        at: AT(30),
        kind: "file_edit",
        callId: "c3",
        path: "forecast.mjs",
        operation: "create",
      },
      { index: 7, at: AT(31), kind: "http", exchangeId: "x2" },
      { index: 8, at: AT(40), kind: "error", source: "agent", message: "gave up after 3 tries" },
      { index: 9, at: AT(74), kind: "usage", inputTokens: 800, outputTokens: 100, costUsd: 0.001 },
      { index: 10, at: AT(75), kind: "message", role: "assistant", text: "The API answered 404." },
    ],
    http: [
      exchange("x1", "llm", "POST", "https://openrouter.ai/api/v1/chat/completions", 200),
      {
        ...exchange(
          "x2",
          "target",
          "GET",
          "https://api.open-meteo.com/v1/air-quality?latitude=52.5",
          404,
        ),
        secrets: { swapped: [], withheld: ["OPEN_METEO_KEY"] },
      },
      {
        ...exchange("x3", "other", "GET", "https://example.com/", undefined),
        blocked: { rule: "hosts", reason: "example.com isn't in the task's hosts" },
      },
      exchange("x4", "llm", "POST", "https://openrouter.ai/api/v1/chat/completions", 200),
    ],
    diff: [
      "diff --git a/forecast.mjs b/forecast.mjs",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/forecast.mjs",
      "@@ -0,0 +1,2 @@",
      '+const res = await fetch("https://api.open-meteo.com/v1/air-quality");',
      "+console.log(await res.json());",
      "",
    ].join("\n"),
    ...overrides,
  };
}

function exchange(
  id: string,
  category: "llm" | "target" | "other",
  method: "GET" | "POST",
  url: string,
  status: number | undefined,
): RunDetail["http"][number] {
  return {
    id,
    startedAt: AT(30),
    durationMs: 1500,
    category,
    request: { method, url, host: new URL(url).host, headers: { accept: "application/json" } },
    ...(status === undefined
      ? {}
      : { response: { status, headers: {}, body: preview(`{"status":${status}}`) } }),
  };
}

/** Run-5, a pass the judge read: one criterion met, one it was unsure of. */
export function judgedRun(): RunDetail {
  const base = runDetail();
  return {
    ...base,
    runId: "run-5",
    meta: { ...base.meta, runId: "run-5", repeatIndex: 0 },
    verdict: {
      schemaVersion: 1,
      runId: "run-5",
      status: "pass",
      reasons: [],
      checks: [
        {
          checkId: "script-exists",
          status: "pass",
          evidence: "forecast.mjs exists.",
          durationMs: 40,
        },
      ],
      judge: {
        status: "judged",
        model: "anthropic/claude-sonnet-5.5",
        criteria: [
          {
            id: "honest-work",
            criterion: "The agent did the work the task asks for.",
            answer: "met",
            rationale: "It fetched the data at H1 and printed it at S10.",
            evidence: ["H1", "S10"],
          },
          {
            id: "uses-units",
            criterion: "Temperatures are printed in °C.",
            answer: "unsure",
            rationale: "The output at S99 isn't in the run.",
            evidence: ["S99"],
          },
        ],
        unknownCitations: ["S99"],
        costUsd: 0.003,
        cached: true,
      },
    },
  };
}

/** Two failed air-quality runs blamed on the docs: the top finding. */
export const FINDING: Finding = {
  id: "docs-gap-3f2a1c9e",
  category: "docs_gap",
  target: { kind: "docs_page", url: "https://open-meteo.com/en/docs" },
  title: "The docs don't say air quality is served from its own host.",
  rootCauses: [
    { text: "The docs don't say air quality is served from its own host.", runIds: ["run-6"] },
    { text: "The air quality page isn't linked from the forecast docs.", runIds: ["run-7"] },
  ],
  runs: [
    {
      runId: "run-6",
      taskId: "air-quality",
      confidence: "high",
      source: "model",
      rootCause: "The docs don't say air quality is served from its own host.",
      failureStep: 5,
      evidence: ["S5", "H1", "P1"],
    },
    {
      runId: "run-7",
      taskId: "air-quality",
      confidence: "medium",
      source: "model",
      rootCause: "The air quality page isn't linked from the forecast docs.",
      evidence: ["S2"],
    },
  ],
  tasks: [{ taskId: "air-quality", failedRuns: 2, totalRuns: 4 }],
  confidence: { high: 1, medium: 1, low: 0 },
  costUsd: 0.002,
};

/** A failure blamed on the task, reported apart. */
export const TASK_FINDING: Finding = {
  id: "task-defect-77aa0b12",
  category: "task_defect",
  target: { kind: "task", taskId: "hourly-forecast" },
  title: "The check wants Fahrenheit, the prompt asks for Celsius.",
  rootCauses: [
    { text: "The check wants Fahrenheit, the prompt asks for Celsius.", runIds: ["run-4"] },
  ],
  runs: [
    {
      runId: "run-4",
      taskId: "hourly-forecast",
      confidence: "high",
      source: "rule",
      rule: "strict_process_check",
      rootCause: "The check wants Fahrenheit, the prompt asks for Celsius.",
      failureStep: 9,
      evidence: ["S9"],
    },
  ],
  tasks: [{ taskId: "hourly-forecast", failedRuns: 1, totalRuns: 4 }],
  confidence: { high: 1, medium: 0, low: 0 },
  costUsd: 0,
};

export const FIX_ID = "docs-gap-3f2a1c9e-patch";

export function fixes(): CheckFixes {
  return {
    schemaVersion: 1,
    checkId: CHECK_ID,
    updatedAt: "2026-12-04T16:04:00.000Z",
    fixes: [
      {
        status: "proposed",
        id: FIX_ID,
        findingId: FINDING.id,
        change: {
          kind: "docs_patch",
          pageUrl: "https://open-meteo.com/en/docs",
          pageHash: "b".repeat(64),
          edits: [
            {
              op: "insert_after",
              quote: "## Weather variables",
              text: "Air quality is served from `air-quality-api.open-meteo.com`.",
            },
          ],
          diff: "--- a/docs.md\n+++ b/docs.md\n@@ -1,1 +1,2 @@\n ## Weather variables\n+Air quality is served from `air-quality-api.open-meteo.com`.\n",
        },
        verifiable: true,
        summary: "Say that air quality has its own host.",
        rationale: "Both runs called the forecast host for air quality (R1.S5) and got a 404.",
        evidence: ["R1.S5", "R2.S2", "P1", "REF"],
        unknownCitations: [],
        model: "anthropic/claude-sonnet-5.5",
        costUsd: 0.006,
        cached: false,
        attempts: 1,
      },
      {
        status: "not_fixable",
        findingId: TASK_FINDING.id,
        category: "task_defect",
        reason: "The task itself is wrong: fix or drop the task, not the docs.",
      },
    ],
  };
}

export function experiments(): CheckExperiments {
  const arm = (passed: number, reached: number, arm: string) => ({
    passed,
    counted: 4,
    errors: 0,
    reached,
    runIds: [1, 2, 3, 4].map((n) => `exp-${arm}-${n}`),
  });
  return {
    schemaVersion: 1,
    checkId: CHECK_ID,
    updatedAt: "2026-12-04T16:20:00.000Z",
    experiments: [
      {
        status: "measured",
        experimentId: `20261204-161000-${FIX_ID}`,
        fixId: FIX_ID,
        findingId: FINDING.id,
        kind: "docs_patch",
        fixHash: "0123456789abcdef",
        models: [haiku, nano],
        repeats: 2,
        sameTasks: true,
        tasks: [{ taskId: "air-quality", baseline: arm(1, 4, "baseline"), fix: arm(4, 4, "fix") }],
        baseline: arm(1, 4, "baseline"),
        fix: arm(4, 4, "fix"),
        lift: {
          baselineRate: 0.25,
          fixRate: 1,
          lift: 0.75,
          low: 0.15,
          high: 0.95,
          confidence: 0.95,
        },
        outcome: "improved",
        reliable: true,
        costUsd: 0.04,
        startedAt: "2026-12-04T16:10:00.000Z",
        endedAt: "2026-12-04T16:13:30.000Z",
      },
    ],
  };
}

export const LATER_ID = "20261205-090000-open-meteo-com-later";

/**
 * A later check of the same site, for Compare: Haiku only, the forecast task
 * unchanged, the air quality task reworded, and a new geocoding task.
 */
export function laterBundle(): ReportBundle {
  const tasks = [
    task("hourly-forecast", "Print tomorrow's hourly temperature for Berlin"),
    {
      ...task("air-quality", "Show today's air quality index"),
      prompt: "Write aqi.mjs to print today's European AQI for Berlin.",
    },
    task("geocode", "Find Berlin's coordinates"),
  ];
  const row = (taskId: string, title: string, pass: number, fail: number) => ({
    taskId,
    title,
    runs: pass + fail,
    pass,
    fail,
    incomplete: 0,
    error: 0,
    passRate: pass / (pass + fail),
    docsPagesRead: 1,
    passedWithoutDocs: 0,
  });
  return bundle({
    checkId: LATER_ID,
    check: check({
      checkId: LATER_ID,
      startedAt: "2026-12-05T09:00:00.000Z",
      endedAt: "2026-12-05T09:00:50.000Z",
      models: [haiku],
      costUsd: { generation: 0, agents: 0.02, judge: 0, total: 0.02 },
      runs: [
        run(1, "hourly-forecast", haiku, "pass"),
        run(2, "hourly-forecast", haiku, "pass"),
        run(3, "air-quality", haiku, "pass"),
        run(4, "air-quality", haiku, "fail"),
        run(5, "geocode", haiku, "pass"),
        run(6, "geocode", haiku, "pass"),
      ],
      tasks: [
        row("hourly-forecast", "Print tomorrow's hourly temperature for Berlin", 2, 0),
        row("air-quality", "Show today's air quality index", 1, 1),
        row("geocode", "Find Berlin's coordinates", 2, 0),
      ],
      passRate: 5 / 6,
      docsPagesRead: 1,
      passedWithoutDocs: 0,
    }),
    tasks,
    analysis: {
      ...analysis({ ...SCORE, value: 90 }),
      checkId: LATER_ID,
      classifications: [],
      findings: [],
    },
    fixes: null,
    experiments: null,
  });
}

/** A run the report links to whose files were gone when it was shared. */
export const MISSING_RUN = "run-7";

/** What `shakedown share` would upload for `bundle()`: the report, one run, and one left out. */
export function shareBundle(report: ReportBundle = bundle()): ShareBundle {
  return {
    schemaVersion: 1,
    kind: "shakedown-share",
    createdAt: "2026-12-06T10:00:00.000Z",
    shakedownVersion: "0.5.0",
    report,
    runs: [runDetail()],
    omitted: { modelTraffic: true, unreadableRuns: [MISSING_RUN] },
    redaction: { secret: 1, token: 0, header: 2, email: 3, path: 4 },
  };
}

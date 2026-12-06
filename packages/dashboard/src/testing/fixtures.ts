import type {
  CheckAnalysis,
  CheckSession,
  ReportBundle,
  ReportListing,
  ReportTask,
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
    classifications: [],
    findings: [],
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
    fixes: null,
    experiments: null,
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

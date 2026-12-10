import {
  type CheckResult,
  type CheckSpecInput,
  type HttpExchange,
  type RunMeta,
  TaskManifestSchema,
  type TrajectoryStep,
  type Verdict,
} from "@shakedownhq/schemas";
import type { SummarizeInput } from "./summary.js";

// Runs built from parts: steps and requests are placed in time by seconds
// after the start, as the real adapter and proxy record them.

const START = Date.parse("2026-12-04T12:00:00.000Z");
export const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
export const preview = (text: string) => ({ text, totalBytes: text.length, truncated: false });

export type Draft = {
  [K in TrajectoryStep["kind"]]: Omit<Extract<TrajectoryStep, { kind: K }>, "index" | "at"> & {
    t: number;
  };
}[TrajectoryStep["kind"]];

export function trajectory(...drafts: Draft[]): TrajectoryStep[] {
  return drafts.map(({ t, ...rest }, index) => ({ ...rest, index, at: at(t) }) as TrajectoryStep);
}

export const fetchCall = (t: number, url: string, callId = url): Draft => ({
  t,
  kind: "tool_call",
  callId,
  tool: "webfetch",
  input: { url, format: "text" },
});

export function request(
  id: string,
  t: number,
  url: string,
  status: number | null = 200,
  extra: Partial<HttpExchange> = {},
): HttpExchange {
  const { host } = new URL(url);
  return {
    id,
    startedAt: at(t),
    durationMs: 50,
    category: "target",
    request: { method: "GET", url, host, headers: {} },
    ...(status === null ? {} : { response: { status, headers: { "Content-Type": "text/html" } } }),
    ...extra,
  };
}

export const CHECKS: CheckSpecInput[] = [
  { id: "wrote-index", description: "index.js exists", type: "fileExists", path: "index.js" },
  {
    id: "prints-price",
    description: "It prints prices",
    type: "commandOutputMatches",
    command: "node index.js",
    pattern: "^.+: \\$\\d+\\.\\d{2}/GB$",
  },
  {
    id: "fetched-index",
    description: "It fetched the index",
    type: "httpRequestMade",
    host: "esim.test",
    pathPattern: "^/price-index\\.json",
    status: 200,
  },
];

export function manifest(checks: CheckSpecInput[] = CHECKS) {
  return TaskManifestSchema.parse({
    id: "price-index",
    title: "Price index",
    version: 1,
    target: { docsUrl: "https://esim.test/developers" },
    difficulty: "easy",
    timeoutSec: 300,
    maxSteps: 40,
    hosts: ["esim.test"],
    checks,
  });
}

export function meta(overrides: Partial<RunMeta> = {}): RunMeta {
  return {
    schemaVersion: 1,
    runId: "20261204-120000-price-index-r0-aaaa",
    taskId: "price-index",
    taskVersion: 1,
    taskHash: "a".repeat(64),
    agent: { name: "opencode", version: "1.0.0" },
    model: { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
    repeatIndex: 0,
    configHash: "b".repeat(64),
    shakedownVersion: "0.0.0",
    startedAt: at(0),
    endedAt: at(42),
    exitReason: "completed",
    ...overrides,
  };
}

/** A verdict where the named checks failed and the rest passed. */
export function verdict(failing: string[] = [], checks: CheckSpecInput[] = CHECKS): Verdict {
  const results: CheckResult[] = checks.map((c) => ({
    checkId: c.id,
    status: failing.includes(c.id) ? "fail" : "pass",
    evidence: `${c.id} evidence`,
    durationMs: 1,
  }));
  return {
    schemaVersion: 1,
    runId: meta().runId,
    status: failing.length > 0 ? "fail" : "pass",
    reasons: [],
    checks: results,
  };
}

/** The real run that started this: four wrong guesses, then the docs, then the right call. */
export type Run = Omit<SummarizeInput, "steps" | "http"> & {
  steps: TrajectoryStep[];
  http: HttpExchange[];
};

export function exploringRun(): Run {
  const steps = trajectory(
    { t: 0, kind: "message", role: "user", text: "Write index.js." },
    { t: 1, kind: "message", role: "assistant", text: "I'll look up the API." },
    fetchCall(2, "https://esim.test/rates"), // S2
    {
      t: 2.5,
      kind: "tool_result",
      callId: "https://esim.test/rates",
      output: preview("404"),
      isError: true,
    },
    { t: 3, kind: "usage", inputTokens: 1000, outputTokens: 50, costUsd: 0.001 },
    // Two fetches in parallel: S5 and S6 start together.
    fetchCall(4, "https://esim.test/rate-card"), // S5
    fetchCall(4, "https://esim.test/pricing"), // S6
    {
      t: 4.6,
      kind: "tool_result",
      callId: "https://esim.test/rate-card",
      output: preview("404"),
      isError: true,
    },
    {
      t: 4.6,
      kind: "tool_result",
      callId: "https://esim.test/pricing",
      output: preview("404"),
      isError: true,
    },
    fetchCall(6, "https://esim.test/developers"), // S9
    {
      t: 6.5,
      kind: "tool_result",
      callId: "https://esim.test/developers",
      output: preview("Docs"),
      isError: false,
    },
    { t: 8, kind: "file_edit", path: "index.js", operation: "create" }, // S11
    {
      t: 9,
      kind: "shell",
      command: "node index.js",
      exitCode: 0,
      output: preview("Macau: $0.02/GB"),
    }, // S12
    { t: 10, kind: "usage", inputTokens: 2000, outputTokens: 80, costUsd: 0.002 },
    { t: 11, kind: "message", role: "assistant", text: "Done." }, // S14
  );
  const http = [
    request("llm1", 1, "https://openrouter.test/api/v1/chat", 200, { category: "llm" }),
    request("h1", 2.1, "https://esim.test/rates", 404),
    // Recorded in the opposite order to the calls: placement must use the URL.
    request("h3", 4.2, "https://esim.test/pricing", 404),
    request("h2", 4.21, "https://esim.test/rate-card", 404),
    request("h4", 6.1, "https://esim.test/developers"),
    request("h5", 9.2, "https://esim.test/price-index.json", 200, {
      response: { status: 200, headers: { "content-type": "application/json" } },
    }),
  ];
  return { meta: meta(), verdict: verdict(), manifest: manifest(), steps, http };
}

/** The exploring run, then the agent reads the SDK's source and says the docs differ (ADR 0078). */
export function workedAroundRun(): Run {
  const run = exploringRun();
  const more = trajectory(
    { t: 11.5, kind: "shell", command: "cat node_modules/esim-sdk/index.js", exitCode: 0 },
    {
      t: 12,
      kind: "message",
      role: "assistant",
      text: "The docs and the installed SDK disagree: the docs say `priceIndex()`, but the SDK exports `prices()`. I'll follow the SDK.",
    },
  );
  const steps = [...run.steps, ...more].map((s, index) => ({ ...s, index }));
  return { ...run, steps };
}

/**
 * The exploring run, where the API first refused the right call with a 406
 * that said what to send, and the agent then got it right (ADR 0079).
 */
export function recoveredRun(): Run {
  const run = exploringRun();
  const docs = run.http.find((h) => h.id === "h4");
  if (docs?.response === undefined) throw new Error("fixture changed");
  docs.response.body = { text: "GET /price-index.json", totalBytes: 21, truncated: false };
  run.http.push(
    request("e1", 9.1, "https://esim.test/price-index.json", 406, {
      response: {
        status: 406,
        headers: { "content-type": "application/json" },
        body: {
          text: '{"error":{"code":"not_acceptable","message":"Send Accept: application/json"}}',
          totalBytes: 80,
          truncated: false,
        },
      },
    }),
  );
  return run;
}

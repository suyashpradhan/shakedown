import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CheckResult,
  type CheckSpecInput,
  type HttpExchange,
  type RunMeta,
  ShakedownError,
  TaskManifestSchema,
  type TrajectoryStep,
  type Verdict,
} from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { RunStore } from "../run-store.js";
import {
  checkKind,
  loadRunSummary,
  requestSteps,
  SUMMARY_LIMITS,
  type SummarizeInput,
  summarizeRun,
} from "./summary.js";

// Runs built from parts: steps and requests are placed in time by seconds
// after the start, as the real adapter and proxy record them.

const START = Date.parse("2026-12-04T12:00:00.000Z");
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const preview = (text: string) => ({ text, totalBytes: text.length, truncated: false });

type Draft = {
  [K in TrajectoryStep["kind"]]: Omit<Extract<TrajectoryStep, { kind: K }>, "index" | "at"> & {
    t: number;
  };
}[TrajectoryStep["kind"]];

function trajectory(...drafts: Draft[]): TrajectoryStep[] {
  return drafts.map(({ t, ...rest }, index) => ({ ...rest, index, at: at(t) }) as TrajectoryStep);
}

const fetchCall = (t: number, url: string, callId = url): Draft => ({
  t,
  kind: "tool_call",
  callId,
  tool: "webfetch",
  input: { url, format: "text" },
});

function request(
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

const CHECKS: CheckSpecInput[] = [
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

function manifest(checks: CheckSpecInput[] = CHECKS) {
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

function meta(overrides: Partial<RunMeta> = {}): RunMeta {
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
function verdict(failing: string[] = [], checks: CheckSpecInput[] = CHECKS): Verdict {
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
type Run = Omit<SummarizeInput, "steps" | "http"> & {
  steps: TrajectoryStep[];
  http: HttpExchange[];
};

function exploringRun(): Run {
  const steps = trajectory(
    { t: 0, kind: "message", role: "user", text: "Write index.js." },
    { t: 1, kind: "message", role: "assistant", text: "I'll look up the API." },
    fetchCall(2, "https://esim.test/api"), // S2
    {
      t: 2.5,
      kind: "tool_result",
      callId: "https://esim.test/api",
      output: preview("404"),
      isError: true,
    },
    { t: 3, kind: "usage", inputTokens: 1000, outputTokens: 50, costUsd: 0.001 },
    // Two fetches in parallel: S5 and S6 start together.
    fetchCall(4, "https://esim.test/api-docs"), // S5
    fetchCall(4, "https://esim.test/docs"), // S6
    {
      t: 4.6,
      kind: "tool_result",
      callId: "https://esim.test/api-docs",
      output: preview("404"),
      isError: true,
    },
    {
      t: 4.6,
      kind: "tool_result",
      callId: "https://esim.test/docs",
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
    request("h1", 2.1, "https://esim.test/api", 404),
    // Recorded in the opposite order to the calls: placement must use the URL.
    request("h3", 4.2, "https://esim.test/docs", 404),
    request("h2", 4.21, "https://esim.test/api-docs", 404),
    request("h4", 6.1, "https://esim.test/developers"),
    request("h5", 9.2, "https://esim.test/price-index.json", 200, {
      response: { status: 200, headers: { "content-type": "application/json" } },
    }),
  ];
  return { meta: meta(), verdict: verdict(), manifest: manifest(), steps, http };
}

describe("checkKind", () => {
  it("calls HTTP checks process checks and the rest outcome checks", () => {
    expect(checkKind("httpRequestMade")).toBe("process");
    expect(checkKind("noHttpErrorsFrom")).toBe("process");
    for (const type of [
      "fileExists",
      "fileContains",
      "commandSucceeds",
      "commandOutputMatches",
    ] as const) {
      expect(checkKind(type)).toBe("outcome");
    }
  });
});

describe("requestSteps", () => {
  it("places each request in the call that made it, by time, then by the URL it names", () => {
    const { steps, http } = exploringRun();
    expect(Object.fromEntries(requestSteps(steps, http.slice(1)))).toEqual({
      h1: 2,
      h2: 5, // /api-docs, not /docs, though both calls started together
      h3: 6,
      h4: 9,
      h5: 12, // made by the program the shell step ran
    });
  });

  it("doesn't take /api for the start of /api-docs", () => {
    const steps = trajectory(
      fetchCall(0, "https://esim.test/api-docs"),
      fetchCall(0, "https://esim.test/api"),
    );
    // Ties go to the later call, so the /api-docs call coming second is where
    // a match without a path boundary would wrongly land.
    const reversed = trajectory(
      fetchCall(0, "https://esim.test/api"),
      fetchCall(0, "https://esim.test/api-docs"),
    );
    const h = request("h", 0.1, "https://esim.test/api", 404);
    expect(requestSteps(steps, [h]).get("h")).toBe(1);
    expect(requestSteps(reversed, [h]).get("h")).toBe(0);
  });

  it("allows a little clock skew, and leaves out requests before any call", () => {
    const steps = trajectory(fetchCall(5, "https://esim.test/a"));
    const early = request("early", 1, "https://esim.test/a");
    const skewed = request("skewed", 4.9, "https://esim.test/a");
    const placed = requestSteps(steps, [early, skewed]);
    expect(placed.has("early")).toBe(false);
    expect(placed.get("skewed")).toBe(0);
  });
});

describe("summarizeRun", () => {
  it("counts the run, its traffic and the docs it read, leaving out model calls", () => {
    const s = summarizeRun(exploringRun());
    expect(s).toMatchObject({
      runId: meta().runId,
      taskId: "price-index",
      model: "openrouter/anthropic/claude-haiku-5.5",
      status: "pass",
      exitReason: "completed",
      durationMs: 42_000,
      counts: {
        steps: 15,
        toolCalls: 5,
        shellCommands: 1,
        failedCommands: 0,
        toolErrors: 3,
        fileEdits: 1,
      },
      checks: { total: 3, failed: [], onlyProcessFailed: false },
      http: { requests: 5, failed: 3, blocked: 0, failedBeforeFirstHit: 3 },
      docs: { pagesRead: 1, llmsTxt: false, openApi: false },
      omittedEvents: 0,
    });
    expect(s.costUsd).toBeCloseTo(0.003);
    expect(s.failure).toBeUndefined();
  });

  it("lays out a timeline in step order: failures, docs read, the first hit, edits, the end", () => {
    const s = summarizeRun(exploringRun());
    expect(s.events.map((e) => [e.step, e.kind])).toEqual([
      [2, "request_failed"],
      [3, "tool_error"],
      [5, "request_failed"],
      [6, "request_failed"],
      [7, "tool_error"],
      [8, "tool_error"],
      [9, "docs_read"],
      [11, "file_edit"],
      [12, "first_hit"],
      [14, "finished"],
    ]);
    expect(s.events[0]?.text).toBe("GET esim.test/api → 404");
    expect(s.events.find((e) => e.kind === "first_hit")?.text).toBe(
      "GET esim.test/price-index.json → 200 (satisfies fetched-index)",
    );
  });

  it("notices the llms.txt and an OpenAPI document among the docs read", () => {
    const run = exploringRun();
    run.http.push(
      request("l", 1.5, "https://esim.test/llms.txt"),
      request("o", 1.6, "https://esim.test/openapi.json"),
    );
    expect(summarizeRun(run).docs).toEqual({ pagesRead: 3, llmsTxt: true, openApi: true });
  });

  it("has no count of guesses without an HTTP check, or when no request satisfied one", () => {
    const fileOnly = CHECKS.slice(0, 2);
    const noCheck = {
      ...exploringRun(),
      manifest: manifest(fileOnly),
      verdict: verdict([], fileOnly),
    };
    expect(summarizeRun(noCheck).http.failedBeforeFirstHit).toBeNull();
    const run = exploringRun();
    run.http = run.http.filter((h) => h.id !== "h5");
    run.verdict = verdict(["fetched-index"]);
    expect(summarizeRun(run).http.failedBeforeFirstHit).toBeNull();
  });

  it("counts blocked and failed requests, and blocked ones as failed guesses", () => {
    const run = exploringRun();
    run.http.splice(
      1,
      0,
      request("b", 2.05, "https://esim.test/admin", null, {
        blocked: { rule: "allowlist", reason: "not allowed" },
      }),
    );
    run.http.push(
      request("x", 2.2, "https://esim.test/reset", null, { error: "connection reset" }),
    );
    const s = summarizeRun(run);
    expect(s.http).toMatchObject({ requests: 7, failed: 5, blocked: 1, failedBeforeFirstHit: 5 });
    expect(s.events.map((e) => e.kind)).toContain("request_blocked");
  });

  it("keeps the first quarter and the last three quarters of a long timeline", () => {
    const drafts: Draft[] = Array.from({ length: 60 }, (_, i) => ({
      t: i,
      kind: "shell",
      command: `try ${i}`,
      exitCode: 1,
    }));
    const run = { ...exploringRun(), steps: trajectory(...drafts), http: [] };
    const s = summarizeRun(run);
    expect(s.events).toHaveLength(SUMMARY_LIMITS.events);
    expect(s.omittedEvents).toBe(20);
    expect(s.events[9]?.step).toBe(9);
    expect(s.events[10]?.step).toBe(30);
    expect(s.events.at(-1)?.step).toBe(59);
  });

  it("cuts long event text to one short line", () => {
    const run = exploringRun();
    run.steps = trajectory({
      t: 0,
      kind: "message",
      role: "assistant",
      text: `Done.\n\n${"x".repeat(500)}`,
    });
    run.http = [];
    const finished = summarizeRun(run).events.find((e) => e.kind === "finished");
    expect(finished?.text.length).toBe(SUMMARY_LIMITS.text + 3);
    expect(finished?.text).not.toContain("\n");
  });
});

describe("the failure step", () => {
  it("process_only: only noHttpErrorsFrom failed, at the first failed request (the real case)", () => {
    const checks: CheckSpecInput[] = [
      ...CHECKS,
      { id: "no-errors", description: "No errors", type: "noHttpErrorsFrom", host: "esim.test" },
    ];
    const run = {
      ...exploringRun(),
      manifest: manifest(checks),
      verdict: verdict(["no-errors"], checks),
    };
    const s = summarizeRun(run);
    expect(s.checks.onlyProcessFailed).toBe(true);
    expect(s.failure).toMatchObject({
      step: 2,
      rule: "process_only",
      why: "only no-errors failed: GET esim.test/api → 404",
      firstTrouble: 2,
    });
    expect(s.failure?.context[0]).toBe("[S1] assistant: I'll look up the API.");
    expect(s.failure?.context).toContain(
      '[S2] tool webfetch: {"url":"https://esim.test/api","format":"text"}',
    );
  });

  it("wrong_request: an HTTP check failed though the agent called the host; its last request there", () => {
    const run = exploringRun();
    run.http = run.http.filter((h) => h.id !== "h5");
    run.verdict = verdict(["fetched-index"]);
    expect(summarizeRun(run).failure).toMatchObject({
      step: 9,
      rule: "wrong_request",
      why: "fetched-index failed; the last request to esim.test was GET esim.test/developers → 200",
    });
  });

  it("missing_request: the agent never called the host, or every call was blocked", () => {
    const run = exploringRun();
    run.http = [];
    run.verdict = verdict(["fetched-index"]);
    expect(summarizeRun(run).failure).toMatchObject({
      step: 14,
      rule: "missing_request",
      why: "fetched-index failed; the agent never called esim.test",
    });
    run.http = [
      request("b", 6.1, "https://esim.test/developers", null, {
        blocked: { rule: "allowlist", reason: "no" },
      }),
    ];
    expect(summarizeRun(run).failure).toMatchObject({ step: 9, rule: "missing_request" });
  });

  it("puts a failed HTTP check before a failed outcome check: the request is upstream", () => {
    const run = exploringRun();
    run.http = run.http.filter((h) => h.id !== "h5");
    run.verdict = verdict(["prints-price", "fetched-index"]);
    expect(summarizeRun(run).failure?.rule).toBe("wrong_request");
  });

  it("bad_output: the agent's last run of its program failed", () => {
    const run = exploringRun();
    run.steps = trajectory(
      { t: 0, kind: "file_edit", path: "index.js", operation: "create" },
      { t: 1, kind: "shell", command: "node index.js", exitCode: 1, output: preview("TypeError") },
      { t: 2, kind: "message", role: "assistant", text: "Done." },
    );
    run.verdict = verdict(["prints-price"]);
    expect(summarizeRun(run).failure).toMatchObject({
      step: 1,
      rule: "bad_output",
      why: "prints-price failed; the agent's last command failed: $ node index.js → exit 1",
    });
  });

  it("bad_output: else the last edit of the file the check looks at", () => {
    const run = exploringRun();
    run.steps = trajectory(
      { t: 0, kind: "file_edit", path: "index.js", operation: "create" },
      { t: 1, kind: "file_edit", path: "notes.md", operation: "create" },
      { t: 2, kind: "shell", command: "node index.js", exitCode: 0 },
      { t: 3, kind: "message", role: "assistant", text: "Done." },
    );
    run.verdict = verdict(["prints-price"]);
    expect(summarizeRun(run).failure).toMatchObject({
      step: 0,
      rule: "bad_output",
      why: "prints-price failed; the last change to index.js before the checks ran",
    });
  });

  it("bad_output: the file was never written", () => {
    const run = exploringRun();
    run.steps = trajectory({
      t: 0,
      kind: "message",
      role: "assistant",
      text: "I couldn't find the API.",
    });
    run.verdict = verdict(["wrote-index"]);
    expect(summarizeRun(run).failure).toMatchObject({
      step: 0,
      rule: "bad_output",
      why: "wrote-index failed; the agent never wrote index.js",
    });
  });

  it("agent_error comes first", () => {
    const run = exploringRun();
    run.steps.push({
      index: 15,
      at: at(12),
      kind: "error",
      source: "agent",
      message: "provider returned 500",
    });
    run.verdict = verdict(["fetched-index"]);
    expect(summarizeRun(run).failure).toMatchObject({ step: 15, rule: "agent_error" });
  });

  it("ran_out: the first trouble after the last edit, else the last step", () => {
    const run = exploringRun();
    run.meta = meta({ exitReason: "timeout" });
    run.steps.push({ index: 15, at: at(12), kind: "shell", command: "node index.js", exitCode: 1 });
    run.verdict = { ...verdict(["prints-price"]), status: "incomplete" };
    expect(summarizeRun(run).failure).toMatchObject({
      step: 15,
      rule: "ran_out",
      why: "ran out of time; stuck since: $ node index.js → exit 1",
    });
    run.steps.pop();
    run.meta = meta({ exitReason: "max_steps" });
    expect(summarizeRun(run).failure).toMatchObject({
      step: 14,
      rule: "ran_out",
      why: "ran out of steps with no error along the way",
    });
  });

  it("unlocated: every check passed and only the judge objected", () => {
    const run = exploringRun();
    run.verdict = { ...verdict(), status: "fail" };
    expect(summarizeRun(run).failure).toMatchObject({
      step: 14,
      rule: "unlocated",
      why: "every check passed; the judge found a criterion unmet",
    });
  });

  it("isn't worked out for runs that passed or hit an infrastructure error", () => {
    const run = exploringRun();
    expect(summarizeRun(run).failure).toBeUndefined();
    run.verdict = { ...verdict(["prints-price"]), status: "error" };
    expect(summarizeRun(run).failure).toBeUndefined();
  });
});

describe("loadRunSummary", () => {
  it("refuses a run that has no verdict yet", () => {
    const root = mkdtempSync(join(tmpdir(), "shakedown-summary-"));
    const dir = join(root, "runs", meta().runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "meta.json"), JSON.stringify(meta()));
    const error = (() => {
      try {
        loadRunSummary(new RunStore(root), meta().runId, manifest());
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(ShakedownError);
    expect((error as ShakedownError).code).toBe("RUN_UNREADABLE");
  });
});

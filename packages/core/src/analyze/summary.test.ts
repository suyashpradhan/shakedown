import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CheckSpecInput, ShakedownError } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import { RunStore } from "../run-store.js";
import {
  at,
  CHECKS,
  type Draft,
  exploringRun,
  fetchCall,
  manifest,
  meta,
  preview,
  request,
  trajectory,
  verdict,
  workedAroundRun,
} from "./fixtures.test-helpers.js";
import {
  checkKind,
  loadRunSummary,
  requestSteps,
  SUMMARY_LIMITS,
  summarizeRun,
} from "./summary.js";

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
      fetchCall(0, "https://esim.test/rate-card"),
      fetchCall(0, "https://esim.test/rates"),
    );
    // Ties go to the later call, so the /api-docs call coming second is where
    // a match without a path boundary would wrongly land.
    const reversed = trajectory(
      fetchCall(0, "https://esim.test/rates"),
      fetchCall(0, "https://esim.test/rate-card"),
    );
    const h = request("h", 0.1, "https://esim.test/rates", 404);
    expect(requestSteps(steps, [h]).get("h")).toBe(1);
    expect(requestSteps(reversed, [h]).get("h")).toBe(0);
  });

  it("doesn't credit a finished call with its URL: the program re-requesting it made the request", () => {
    // Found by the classifier's live test: the agent fetched a URL, then wrote
    // a program that requested it again. The fetch had returned by then.
    const steps = trajectory(
      fetchCall(3, "https://esim.test/api/v1/prices"), // S0
      {
        t: 3.5,
        kind: "tool_result",
        callId: "https://esim.test/api/v1/prices",
        output: preview("404"),
        isError: true,
      },
      { t: 5, kind: "file_edit", path: "index.js", operation: "create" },
      { t: 6, kind: "shell", command: "node index.js", exitCode: 1 }, // S3
    );
    const http = [
      request("fetch", 3.1, "https://esim.test/api/v1/prices", 404),
      request("program", 6.1, "https://esim.test/api/v1/prices", 404),
    ];
    expect(Object.fromEntries(requestSteps(steps, http))).toEqual({ fetch: 0, program: 3 });
  });

  it("puts a request after every call finished on the latest call", () => {
    const steps = trajectory(fetchCall(1, "https://esim.test/a"), {
      t: 1.5,
      kind: "tool_result",
      callId: "https://esim.test/a",
      output: preview("ok"),
      isError: false,
    });
    expect(requestSteps(steps, [request("late", 9, "https://esim.test/b")]).get("late")).toBe(0);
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
      http: {
        requests: 5,
        failed: 3,
        blocked: 0,
        failedBeforeFirstHit: 3,
        blockedBeforeFirstHit: 0,
      },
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
    expect(s.events[0]?.text).toBe("GET esim.test/rates → 404");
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
      // After the first right call: blocked, but not a guess before it.
      request("late", 99, "https://www.google.com/search", null, {
        category: "other",
        blocked: { rule: "allowlist", reason: "not allowed" },
      }),
    );
    const s = summarizeRun(run);
    expect(s.http).toMatchObject({
      requests: 8,
      failed: 6,
      blocked: 2,
      failedBeforeFirstHit: 5,
      blockedBeforeFirstHit: 1,
    });
    expect(s.events.map((e) => e.kind)).toContain("request_blocked");
  });

  it("doesn't count spec probes as failed requests or guesses, but counts them (ADR 0079)", () => {
    const run = exploringRun();
    run.http.splice(
      1,
      0,
      request("p1", 2.01, "https://esim.test/openapi.json", 404),
      request("p2", 2.02, "https://esim.test/api/v1", 404),
    );
    const s = summarizeRun(run);
    expect(s.http).toMatchObject({
      requests: 7,
      failed: 3,
      failedBeforeFirstHit: 3,
      specProbes: 2,
    });
  });

  it("records the errors a pass recovered from, with the step and the page's full URL (ADR 0079)", () => {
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
    const s = summarizeRun(run);
    expect(s.recoveredErrors).toEqual([
      {
        method: "GET",
        endpoint: "/price-index.json",
        status: 406,
        code: "not_acceptable",
        message: "Send Accept: application/json",
        step: 12,
        page: "https://esim.test/developers",
      },
    ]);
    // A failed run has a failure step instead.
    const failed = exploringRun();
    failed.http.push(...run.http.slice(-1));
    failed.verdict = verdict(["prints-price"]);
    expect(summarizeRun(failed).recoveredErrors).toBeUndefined();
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
      why: "only no-errors failed: GET esim.test/rates → 404",
      firstTrouble: 2,
    });
    expect(s.failure?.context[0]).toBe("[S1] assistant: I'll look up the API.");
    expect(s.failure?.context).toContain(
      '[S2] tool webfetch: {"url":"https://esim.test/rates","format":"text"}',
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

describe("summarizeRun: worked around wrong docs (ADR 0078)", () => {
  it("records the agent's words, the source it read and the page, on a pass", () => {
    const summary = summarizeRun(workedAroundRun());
    expect(summary.workedAround).toEqual({
      quote:
        "The docs and the installed SDK disagree: the docs say `priceIndex()`, but the SDK exports `prices()`.",
      sourceFile: "node_modules/esim-sdk/index.js",
      page: "https://esim.test/developers",
      step: 16,
    });
  });

  it("records nothing for a run that didn't, or for a failed run that did", () => {
    expect(summarizeRun(exploringRun()).workedAround).toBeUndefined();
    const failed = { ...workedAroundRun(), verdict: verdict(["prints-price"]) };
    expect(summarizeRun(failed).workedAround).toBeUndefined();
  });
});

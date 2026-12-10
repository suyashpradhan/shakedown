import type { CheckSpecInput } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import {
  at,
  CHECKS,
  exploringRun,
  manifest,
  meta,
  type Run,
  request,
  verdict,
} from "./fixtures.test-helpers.js";
import { classifyByRules } from "./rules.js";
import { summarizeRun } from "./summary.js";

const WITH_NO_ERRORS: CheckSpecInput[] = [
  ...CHECKS,
  { id: "no-errors", description: "No errors", type: "noHttpErrorsFrom", host: "esim.test" },
];

function rulesFor(run: Run) {
  return classifyByRules({ ...run, summary: summarizeRun(run) });
}

describe("classifyByRules", () => {
  it("strict_process_check: only noHttpErrorsFrom failed, so the task is at fault", () => {
    const run = {
      ...exploringRun(),
      manifest: manifest(WITH_NO_ERRORS),
      verdict: verdict(["no-errors"], WITH_NO_ERRORS),
    };
    expect(rulesFor(run)).toMatchObject({
      rule: "strict_process_check",
      category: "task_defect",
      rootCause:
        "The work passed every outcome check; only no-errors failed, after a failed request while the agent explored.",
      evidence: ["S2"],
    });
    expect(rulesFor(run)?.explanation).toContain(
      "3 failed requests came before the first right call",
    );
  });

  it("leaves a strict check to the model when an outcome check failed too", () => {
    const run = {
      ...exploringRun(),
      manifest: manifest(WITH_NO_ERRORS),
      verdict: verdict(["no-errors", "prints-price"], WITH_NO_ERRORS),
    };
    expect(rulesFor(run)).toBeUndefined();
  });

  it("doesn't blame the task for a run that stopped with no check failed", () => {
    // [].every(...) is true: without onlyProcessFailed, a run cut off before
    // its checks ran would be called a task defect.
    const run = {
      ...exploringRun(),
      manifest: manifest(WITH_NO_ERRORS),
      meta: meta({ exitReason: "timeout" }),
    };
    run.verdict = { ...verdict([], WITH_NO_ERRORS), status: "incomplete" };
    expect(rulesFor(run)).toBeUndefined();
  });

  it("leaves a failed httpRequestMade to the model, even when the output passed (it may be hard-coded)", () => {
    const run = exploringRun();
    run.http = run.http.filter((h) => h.id !== "h5");
    run.verdict = verdict(["fetched-index"]);
    expect(rulesFor(run)).toBeUndefined();
  });

  it("sandbox_error: the runner or proxy failed, not the agent", () => {
    const run = exploringRun();
    run.verdict = verdict(["prints-price"]);
    run.steps.push({
      index: 15,
      at: at(12),
      kind: "error",
      source: "proxy",
      message: "upstream certificate refused",
    });
    expect(rulesFor(run)).toMatchObject({
      rule: "sandbox_error",
      category: "environment",
      rootCause: "Shakedown's proxy failed during the run.",
      evidence: ["S15"],
    });
  });

  it("doesn't treat the agent's own error as the sandbox's", () => {
    const run = exploringRun();
    run.verdict = verdict(["prints-price"]);
    run.steps.push({
      index: 15,
      at: at(12),
      kind: "error",
      source: "agent",
      message: "provider returned 500",
    });
    expect(rulesFor(run)).toBeUndefined();
  });

  it("host_unreachable: every request to a task host failed before a response", () => {
    const run = exploringRun();
    run.verdict = verdict(["fetched-index", "prints-price"]);
    run.http = [
      request("d1", 2.1, "https://esim.test/rates", null, {
        error: "getaddrinfo ENOTFOUND esim.test",
      }),
      request("d2", 4.2, "https://esim.test/pricing", null, {
        error: "getaddrinfo ENOTFOUND esim.test",
      }),
    ];
    expect(rulesFor(run)).toMatchObject({
      rule: "host_unreachable",
      category: "environment",
      rootCause: "esim.test was unreachable from the sandbox: none of 2 requests got a response.",
      evidence: ["S2"],
    });
    expect(rulesFor(run)?.explanation).toContain("getaddrinfo ENOTFOUND esim.test");
  });

  it("doesn't call a host unreachable if any request got an answer, even an error", () => {
    const run = exploringRun();
    run.verdict = verdict(["fetched-index"]);
    run.http = [
      request("d1", 2.1, "https://esim.test/rates", null, { error: "connection reset" }),
      request("d2", 4.2, "https://esim.test/pricing", 404),
    ];
    expect(rulesFor(run)).toBeUndefined();
  });

  it("doesn't count blocked requests or model calls as attempts to reach the host", () => {
    const run = exploringRun();
    run.verdict = verdict(["fetched-index"]);
    run.http = [
      request("b", 2.1, "https://esim.test/rates", null, {
        blocked: { rule: "allowlist", reason: "no" },
      }),
    ];
    expect(rulesFor(run)).toBeUndefined();
  });

  it("checks the sandbox first: its error explains whatever else went wrong", () => {
    const run = {
      ...exploringRun(),
      manifest: manifest(WITH_NO_ERRORS),
      verdict: verdict(["no-errors"], WITH_NO_ERRORS),
    };
    run.steps.push({
      index: 15,
      at: at(12),
      kind: "error",
      source: "runner",
      message: "container killed",
    });
    expect(rulesFor(run)?.rule).toBe("sandbox_error");
  });
});

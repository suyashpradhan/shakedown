import { RunDetailSchema } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { bundle, judgedRun, runDetail } from "../testing/fixtures.js";
import { webHref } from "./format.js";
import {
  citationAnchor,
  classificationOf,
  diffLines,
  exchangeFailed,
  offset,
  requests,
  runDurationMs,
  runsOfTask,
  timeline,
  usage,
} from "./run.js";

describe("the run fixtures", () => {
  it("are what /api/runs serves", () => {
    expect(() => RunDetailSchema.parse(runDetail())).not.toThrow();
    expect(() => RunDetailSchema.parse(judgedRun())).not.toThrow();
  });
});

describe("timeline and usage", () => {
  it("follows the steps by index, and sums the usage lines instead of showing them", () => {
    const run = runDetail();
    const shuffled = [...run.trajectory].reverse();
    expect(timeline(shuffled).map((s) => s.index)).toEqual([0, 1, 2, 3, 5, 6, 7, 8, 10]);
    expect(usage(run.trajectory)).toEqual({ inputTokens: 2000, outputTokens: 400, costUsd: 0.003 });
  });

  it("has no cost when no step reported one", () => {
    const steps = runDetail().trajectory.map((s) =>
      s.kind === "usage" ? { ...s, costUsd: undefined } : s,
    );
    expect(usage(steps).costUsd).toBeNull();
  });
});

describe("requests", () => {
  it("numbers the requests that weren't to the model provider, as the judge does", () => {
    const { product, model } = requests(runDetail().http);
    expect(product.map((p) => [p.label, p.exchange.id])).toEqual([
      ["H1", "x2"],
      ["H2", "x3"],
    ]);
    expect(model.map((m) => m.id)).toEqual(["x1", "x4"]);
  });

  it("calls a request failed when it was refused, got no answer or an error status", () => {
    const [llm, notFound, blocked] = runDetail().http;
    expect(llm && exchangeFailed(llm)).toBe(false);
    expect(notFound && exchangeFailed(notFound)).toBe(true);
    expect(blocked && exchangeFailed(blocked)).toBe(true);
    // Refused by a guard even if something answered it.
    if (llm)
      expect(exchangeFailed({ ...llm, blocked: { rule: "hosts", reason: "not allowed" } })).toBe(
        true,
      );
  });
});

describe("citationAnchor", () => {
  it("links a citation only to a step or request the run has", () => {
    const run = runDetail();
    expect(citationAnchor("S5", run)).toBe("S5");
    expect(citationAnchor("H2", run)).toBe("H2");
    // A usage line isn't shown, there's no third request, and docs pages aren't on this page.
    expect(citationAnchor("S4", run)).toBeUndefined();
    expect(citationAnchor("S99", run)).toBeUndefined();
    expect(citationAnchor("H3", run)).toBeUndefined();
    expect(citationAnchor("H0", run)).toBeUndefined();
    expect(citationAnchor("P1", run)).toBeUndefined();
  });
});

describe("the rest", () => {
  it("reads a diff line by line", () => {
    expect(diffLines(runDetail().diff).map((l) => l.kind)).toEqual([
      "file",
      "file",
      "file",
      "file",
      "hunk",
      "add",
      "add",
    ]);
    expect(diffLines("")).toEqual([]);
    expect(diffLines("@@ -1 +1 @@\n-old\n+new\n same").map((l) => l.kind)).toEqual([
      "hunk",
      "remove",
      "add",
      "context",
    ]);
  });

  it("times the run and each step from its start", () => {
    const { meta } = runDetail();
    expect(runDurationMs(meta)).toBe(75_000);
    expect(runDurationMs({ ...meta, endedAt: undefined })).toBeNull();
    expect(offset(meta, "2026-12-04T16:02:15.000Z")).toBe("+1:05");
    // Steps can be stamped a moment before the run's start; never a negative time.
    expect(offset(meta, "2026-12-04T16:01:09.000Z")).toBe("+0:00");
  });

  it("finds the run's explanation and a task's runs in the check", () => {
    expect(classificationOf(bundle(), "run-6")?.status).toBe("classified");
    expect(classificationOf(bundle(), "run-1")).toBeUndefined();
    expect(runsOfTask(bundle(), "air-quality").map((r) => r.runId)).toEqual([
      "run-5",
      "run-6",
      "run-7",
      "run-8",
    ]);
  });

  it("links out only to web addresses", () => {
    expect(webHref("https://open-meteo.com/en/docs")).toBe("https://open-meteo.com/en/docs");
    expect(webHref("javascript:alert(1)")).toBeUndefined();
    expect(webHref("JaVaScRiPt:alert(1)")).toBeUndefined();
    expect(webHref("data:text/html,x")).toBeUndefined();
  });
});

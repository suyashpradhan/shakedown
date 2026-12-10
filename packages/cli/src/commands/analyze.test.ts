import { join } from "node:path";
import {
  type AnalyzeCheckOptions,
  type CheckAnalysis,
  type CheckSession,
  clusterFindings,
  fixHash,
  type LoadedConfig,
  type RunClassification,
  SCHEMA_VERSION,
  Secret,
  ShakedownConfigSchema,
} from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import { formatAnalysis, scoreLines } from "./analyze.js";

const cwd = process.cwd();
const DIR = join(cwd, ".shakedown", "checks", "20261204-120000-esim-test-cc11");
const modelKey = {
  secret: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
  hosts: [],
  methods: "any" as const,
};

let n = 0;
function classified(overrides: Partial<Extract<RunClassification, { status: "classified" }>> = {}) {
  n += 1;
  return {
    status: "classified" as const,
    runId: `20261204-120000-price-index-r${n}-aaaa`,
    taskId: "price-index",
    category: "docs_gap" as const,
    confidence: "high" as const,
    source: "model" as const,
    model: "test/classifier",
    rootCause: "The docs never give the price index URL.",
    explanation: "…",
    evidence: [],
    docsPage: "https://esim.test/developers",
    unknownCitations: [],
    costUsd: 0.01,
    cached: false,
    ...overrides,
  };
}

function analysis(
  classifications: RunClassification[],
  overrides: Partial<CheckAnalysis> = {},
): CheckAnalysis {
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: "20261204-120000-esim-test-cc11",
    analyzedAt: "2026-12-04T13:00:00.000Z",
    classifierModel: "test/classifier",
    docsShown: true,
    costUsd: 0.0123,
    summaries: [],
    classifications,
    findings: clusterFindings(classifications, { runsPerTask: { "price-index": 3, plans: 3 } })
      .findings,
    unreadable: [],
    ...overrides,
  };
}

describe("formatAnalysis", () => {
  it("lists findings most runs first, with where to fix them and the tasks they hit", () => {
    const text = formatAnalysis(
      analysis([
        classified(),
        classified({ taskId: "plans" }),
        classified({
          category: "task_defect",
          source: "rule",
          rule: "strict_process_check",
          rootCause: "Only no-http-errors failed.",
          confidence: "low",
        }),
      ]),
      { path: join(DIR, "analysis.json"), color: false },
    );
    expect(text).toContain("0 runs · 3 failed: 1 by rule, 2 by model · $0.0123");
    expect(text).toContain("Findings, most runs first:");
    expect(text).toContain("  1. docs_gap · https://esim.test/developers\n");
    expect(text).toContain("     The docs never give the price index URL.");
    expect(text).toMatch(/1\/3 runs of plans, 1\/3 runs of price-index · docs-gap-[0-9a-f]{8}/);
    expect(text).toContain("  2. task_defect · task price-index · 1 low confidence");
    expect(text).toContain("task_defect means the test was wrong, not the docs");
    expect(text).toContain(
      `Record: ${join(".shakedown", "checks", "20261204-120000-esim-test-cc11", "analysis.json")}`,
    );
  });

  it("tips off a missing OpenAPI spec when agents probed for one (ADR 0079)", () => {
    // Only `http.specProbes` is read: the rest of each summary doesn't matter here.
    const summary = (specProbes: number | undefined) =>
      ({
        http: { requests: 1, failed: 0, blocked: 0, failedBeforeFirstHit: null, specProbes },
      }) as unknown as CheckAnalysis["summaries"][number];
    const text = formatAnalysis(
      analysis([], { summaries: [summary(3), summary(0), summary(undefined)] }),
      { path: join(DIR, "analysis.json"), color: false },
    );
    expect(text).toContain(
      "Tip: in 1 of 3 runs agents first looked for an OpenAPI spec or API index (/openapi.json, /api-docs…) and found none.",
    );
    expect(
      formatAnalysis(analysis([], { summaries: [summary(0)] }), {
        path: join(DIR, "analysis.json"),
        color: false,
      }),
    ).not.toContain("Tip:");
  });

  it("shows only the top few when asked, and says how many there are", () => {
    const text = formatAnalysis(
      analysis([
        classified({ docsPage: "https://esim.test/a" }),
        classified({ docsPage: "https://esim.test/b" }),
        classified({ docsPage: "https://esim.test/c" }),
        classified({ docsPage: "https://esim.test/d" }),
      ]),
      { path: "analysis.json", color: false, limit: 3 },
    );
    expect(text).toContain("Top 3 of 4 findings:");
    expect(text).not.toContain("  4. ");
  });

  it("says what went unexplained: skipped runs, unreadable runs, no docs, nothing failed", () => {
    const text = formatAnalysis(
      analysis(
        [
          {
            status: "skipped",
            runId: "20261204-120000-price-index-r9-aaaa",
            taskId: "price-index",
            model: "test/classifier",
            reason: "the spend limit was reached",
          },
        ],
        {
          docsShown: false,
          unreadable: [
            { runId: "20261204-120000-price-index-r8-aaaa", reason: "meta.json missing" },
          ],
        },
      ),
      { path: "analysis.json", color: false },
    );
    expect(text).toContain("1 failed: 0 by rule, 0 by model, 1 not classified");
    expect(text).toContain("no docs page map, so the model couldn't read the docs");
    expect(text).toContain("No findings.");
    expect(text).toContain("Not classified: the spend limit was reached");
    expect(text).toContain("Couldn't read 20261204-120000-price-index-r8-aaaa: meta.json missing");
    expect(formatAnalysis(analysis([]), { path: "a", color: false })).toContain("No run failed.");
  });

  it("shows the Shakedown Score first, with what it left out and why", () => {
    const score = {
      value: 72,
      counted: 9,
      passed: 7,
      guessed: 2,
      leftOut: { errors: 1, taskDefect: 2, environment: 1 },
      unclassified: 1,
      tasks: [{ taskId: "price-index", value: 72, counted: 9 }],
      models: [
        { model: "test/big", value: 90, counted: 5 },
        { model: "test/small", value: 50, counted: 4 },
      ],
    };
    const text = formatAnalysis(analysis([], { score }), { path: "a", color: false });
    expect(text.split("\n").slice(1, 5)).toEqual([
      "Shakedown Score 72/100 · 9 runs counted · 7 passed: 5 cleanly, 2 after a wrong request first (each counts 3/4)",
      "  Left out: 1 infrastructure error, 2 blamed on the task, 1 blamed on Shakedown's sandbox",
      "  1 failed run not classified, so counted against the score",
      "  By model: test/big 90 · test/small 50",
    ]);
  });

  it("shows an experiment under its fix only if it ran that version of the fix", () => {
    const finding = classified();
    const shown = analysis([finding]);
    const findingId = shown.findings[0]?.id ?? "";
    const fix = {
      status: "proposed" as const,
      id: `${findingId}-patch`,
      findingId,
      change: { kind: "agents_file" as const, path: "AGENTS.md" as const, content: "# Notes\n" },
      verifiable: true,
      summary: "Say where the price index is",
      rationale: "…",
      evidence: ["R1.S4"],
      unknownCitations: [],
      model: "test/fixer",
      costUsd: 0.01,
      cached: false,
      attempts: 1,
    };
    const experiment = (fixHash: string) => ({
      status: "skipped" as const,
      fixId: fix.id,
      findingId,
      kind: "agents_file" as const,
      fixHash,
      reason: "no budget left for this experiment",
    });
    const text = (fixHash: string) =>
      formatAnalysis(shown, {
        path: "a",
        color: false,
        fixes: [fix],
        experiments: [experiment(fixHash)],
      });
    expect(text(fixHash(fix))).toContain("Not verified: no budget left");
    expect(text("0123456789abcdef")).not.toContain("Not verified");
  });

  it("says how many passes worked around wrong docs (ADR 0078)", () => {
    const score = {
      value: 75,
      counted: 2,
      passed: 2,
      guessed: 0,
      workedAround: 1,
      leftOut: { errors: 0, taskDefect: 0, environment: 0 },
      unclassified: 0,
      tasks: [{ taskId: "price-index", value: 75, counted: 2 }],
      models: [{ model: "test/big", value: 75, counted: 2 }],
    };
    expect(scoreLines(score, false)).toEqual([
      "Shakedown Score 75/100 · 2 runs counted · 2 passed: 1 cleanly, 1 by working around wrong docs (each counts 1/2)",
    ]);
    expect(scoreLines({ ...score, workedAround: undefined }, false)[0]).toBe(
      "Shakedown Score 75/100 · 2 runs counted · 2 passed",
    );
  });

  it("says when no run could be scored, and shows nothing for analyses older than the score", () => {
    expect(scoreLines(null, false)).toEqual(["Shakedown Score n/a: no run could be counted"]);
    expect(scoreLines(undefined, false)).toEqual([]);
    expect(formatAnalysis(analysis([]), { path: "a", color: false })).not.toContain(
      "Shakedown Score",
    );
  });
});

describe("shakedown analyze", () => {
  function harness(overrides: Partial<CliDeps> = {}) {
    let out = "";
    let err = "";
    const calls: { find: Array<string | undefined>; analyze: AnalyzeCheckOptions[] } = {
      find: [],
      analyze: [],
    };
    const loaded: LoadedConfig = {
      path: join(cwd, "shakedown.config.ts"),
      config: ShakedownConfigSchema.parse({
        models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
      }),
      paths: { tasksDir: join(cwd, "tasks"), outDir: join(cwd, ".shakedown") },
      hash: "c".repeat(64),
    };
    const deps: CliDeps = {
      ...defaultDeps,
      loadConfigOrDefaults: async () => ({ ...loaded, fromFile: false }),
      readEnvFile: () => ({}),
      resolveSecrets: () => [modelKey],
      findCheck: (_outDir, id) => {
        calls.find.push(id);
        return DIR;
      },
      readCheck: () => ({ runs: [{}, {}] }) as unknown as CheckSession,
      analyzeCheck: async (options) => {
        calls.analyze.push(options);
        options.onEvent?.({ type: "classified", classification: classified(), done: 1, of: 1 });
        return { analysis: analysis([classified()]), path: join(DIR, "analysis.json") };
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
    return { deps, io, calls, out: () => out, err: () => err };
  }

  it("analyses the newest check with the default model, and prints the findings", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "analyze"], h.io, h.deps)).toBe(ExitCode.Success);
    expect(h.calls.find).toEqual([undefined]);
    expect(h.calls.analyze[0]).toMatchObject({
      outDir: join(cwd, ".shakedown"),
      checkDir: DIR,
      classifierModel: "anthropic/claude-sonnet-5.5",
    });
    expect(h.err()).toContain("· anthropic/claude-sonnet-5.5 up to $1.00");
    expect(h.err()).toMatch(/\[1\/1\] .*: docs_gap \(model, high\)/);
    expect(h.out()).toContain("1. docs_gap · https://esim.test/developers");
  });

  it("takes a check id, a model and a budget", async () => {
    const h = harness();
    await run(
      [
        "node",
        "shakedown",
        "analyze",
        "20261204-120000-esim-test-cc11",
        "--model",
        "m/x",
        "--budget",
        "0.5",
      ],
      h.io,
      h.deps,
    );
    expect(h.calls.find).toEqual(["20261204-120000-esim-test-cc11"]);
    expect(h.calls.analyze[0]?.classifierModel).toBe("m/x");
    expect(h.err()).toContain("m/x up to $0.50");
  });

  it("runs only the rules when the model key isn't set", async () => {
    const h = harness({ resolveSecrets: () => [] });
    expect(await run(["node", "shakedown", "analyze"], h.io, h.deps)).toBe(ExitCode.Success);
    expect(h.calls.analyze[0]?.classifierModel).toBeNull();
    expect(h.err()).toContain("OPENROUTER_API_KEY not set: only the rules run");
  });

  it("refuses a bad budget before reading anything", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "analyze", "--budget", "0"], h.io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(h.calls.find).toEqual([]);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CheckAnalysisSchema,
  type CheckSession,
  type PageMap,
  type RunClassification,
  SCHEMA_VERSION,
} from "@shakedown-dev/schemas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeTaskFolder } from "../generate/prove.js";
import { RunStore } from "../run-store.js";
import { analyzeCheck, findCheck, readCheck } from "./analysis.js";
import type { ClassifyInput, RunClassifier } from "./classifier.js";
import { exploringRun, manifest, meta, type Run, verdict } from "./fixtures.test-helpers.js";

// analyzeCheck on real files: run folders written by the run store, the
// check's task folders, and the generation's page map and record.

const GENERATION = "20261204-110000-esim-test-gg11";
const CHECK = "20261204-120000-esim-test-cc11";

let out: string;
let checkDir: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "shakedown-analyze-"));
  checkDir = join(out, "checks", CHECK);
  mkdirSync(checkDir, { recursive: true });
  writeTaskFolder(join(checkDir, "tasks"), {
    manifest: { ...manifest(), docsPages: ["https://esim.test/developers"] },
    prompt: "Write index.js that prints the 3 cheapest.\n",
  });
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

function saveRun(runId: string, run: Run): void {
  const writer = new RunStore(out).create({ ...run.meta, runId });
  writer.writeTrajectory(run.steps);
  writer.writeHttp(run.http.map((h) => `${JSON.stringify(h)}\n`).join(""));
  writer.finish(
    { endedAt: meta().endedAt ?? "", exitReason: "completed" },
    { ...run.verdict, runId },
  );
}

const PASS = "20261204-120000-price-index-r0-aaaa";
const FAIL = "20261204-120000-price-index-r1-bbbb";

function check(runIds: string[]): CheckSession {
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: CHECK,
    startUrl: "https://esim.test/developers",
    startedAt: "2026-12-04T12:00:00.000Z",
    endedAt: "2026-12-04T12:30:00.000Z",
    generationId: GENERATION,
    tasksRequested: 1,
    tasksAccepted: 1,
    models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    repeats: Math.max(1, runIds.length),
    judge: false,
    budgetUsd: 5,
    costUsd: { generation: 0, agents: 0, judge: 0, total: 0 },
    runs: runIds.map((runId) => ({
      runId,
      taskId: "price-index",
      model: { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
      status: runId === FAIL ? "fail" : "pass",
      docsPagesRead: 1,
    })),
    tasks: [],
    passRate: 0.5,
    docsPagesRead: 1,
    passedWithoutDocs: 0,
    skippedRuns: 0,
  };
}

function failing(): Run {
  const run = exploringRun();
  run.http = run.http.filter((h) => h.id !== "h5");
  run.verdict = verdict(["fetched-index"]);
  return run;
}

function writeGeneration(withPages: boolean): void {
  const dir = join(out, "generated", GENERATION);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "generation.json"),
    JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      generationId: GENERATION,
      startUrl: "https://esim.test/developers",
      model: "anthropic/claude-sonnet-5.5",
      requested: 1,
      startedAt: "2026-12-04T11:00:00.000Z",
      endedAt: "2026-12-04T11:05:00.000Z",
      costUsd: 0.1,
      pages: { read: 1, skipped: 0, discovery: "links", truncated: false },
      tasks: [
        {
          title: "Price index",
          status: "accepted",
          stage: "prove",
          taskId: "price-index",
          whyDocsNeeded: "The index lives at /price-index.json.",
        },
      ],
    }),
  );
  if (!withPages) return;
  const pages: PageMap = {
    schemaVersion: 1,
    startUrl: "https://esim.test/developers",
    readAt: "2026-12-04T11:00:00.000Z",
    discovery: "links",
    pages: [
      {
        url: "https://esim.test/developers",
        title: "Developers",
        format: "markdown",
        markdown: "# Developers",
        hash: "c".repeat(64),
      },
    ],
    skipped: [],
    truncated: false,
  };
  writeFileSync(join(dir, "pages.json"), JSON.stringify(pages));
}

/** Records what it was asked, and answers like the model would. */
function recording(seen: ClassifyInput[]): RunClassifier {
  return async (input): Promise<RunClassification> => {
    seen.push(input);
    return {
      status: "classified",
      runId: input.summary.runId,
      taskId: input.summary.taskId,
      category: "docs_gap",
      confidence: "high",
      source: "model",
      model: "test/classifier",
      rootCause: "No URL for the index.",
      explanation: "…",
      evidence: ["S9"],
      docsPage: "https://esim.test/developers",
      unknownCitations: [],
      costUsd: 0.01,
      cached: false,
    };
  };
}

describe("analyzeCheck", () => {
  it("summarizes every run, classifies the failed ones with the docs, and saves analysis.json", async () => {
    saveRun(PASS, exploringRun());
    saveRun(FAIL, failing());
    writeGeneration(true);
    const seen: ClassifyInput[] = [];
    const { analysis, path } = await analyzeCheck({
      outDir: out,
      checkDir,
      check: check([PASS, FAIL]),
      classify: recording(seen),
      classifierModel: "test/classifier",
      now: () => new Date("2026-12-04T13:00:00.000Z"),
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      prompt: "Write index.js that prints the 3 cheapest.\n",
      whyDocsNeeded: "The index lives at /price-index.json.",
      pageMap: { pages: [{ url: "https://esim.test/developers" }] },
      summary: { runId: FAIL, status: "fail" },
    });
    expect(analysis).toMatchObject({
      checkId: CHECK,
      analyzedAt: "2026-12-04T13:00:00.000Z",
      classifierModel: "test/classifier",
      docsShown: true,
      costUsd: 0.01,
      summaries: [{ runId: PASS }, { runId: FAIL }],
      classifications: [{ runId: FAIL, category: "docs_gap" }],
      findings: [{ category: "docs_gap", tasks: [{ failedRuns: 1, totalRuns: 2 }] }],
      unreadable: [],
    });
    expect(path).toBe(join(checkDir, "analysis.json"));
    expect(CheckAnalysisSchema.parse(JSON.parse(readFileSync(path, "utf8")))).toEqual(analysis);
  });

  it("says when there was no page map, and classifies without one", async () => {
    saveRun(FAIL, failing());
    writeGeneration(false);
    const seen: ClassifyInput[] = [];
    const { analysis } = await analyzeCheck({
      outDir: out,
      checkDir,
      check: check([FAIL]),
      classify: recording(seen),
      classifierModel: null,
    });
    expect(analysis.docsShown).toBe(false);
    expect(seen[0]?.pageMap).toBeUndefined();
    expect(analysis.classifierModel).toBeNull();
  });

  it("lists a run it can't read instead of stopping, and analyses the rest", async () => {
    saveRun(FAIL, failing());
    const missing = "20261204-120000-price-index-r2-cccc";
    const { analysis } = await analyzeCheck({
      outDir: out,
      checkDir,
      check: check([missing, FAIL]),
      classify: recording([]),
      classifierModel: null,
    });
    expect(analysis.unreadable.map((u) => u.runId)).toEqual([missing]);
    expect(analysis.unreadable[0]?.reason).toMatch(/missing|not found|ENOENT/);
    expect(analysis.summaries.map((s) => s.runId)).toEqual([FAIL]);
  });

  it("doesn't count a skipped classification's cost, and keeps it out of findings", async () => {
    saveRun(FAIL, failing());
    const { analysis } = await analyzeCheck({
      outDir: out,
      checkDir,
      check: check([FAIL]),
      classify: async (input) => ({
        status: "skipped",
        runId: input.summary.runId,
        taskId: input.summary.taskId,
        model: "test/classifier",
        reason: "the spend limit was reached",
      }),
      classifierModel: "test/classifier",
    });
    expect(analysis.costUsd).toBe(0);
    expect(analysis.findings).toEqual([]);
    expect(analysis.classifications).toMatchObject([{ status: "skipped" }]);
  });
});

describe("findCheck and readCheck", () => {
  it("finds the newest check, or the one named, and says how to make one when there's none", () => {
    expect(() => findCheck(join(out, "nowhere"))).toThrow(/no checks in/);
    writeFileSync(join(checkDir, "check.json"), JSON.stringify(check([])));
    const older = join(out, "checks", "20261203-120000-esim-test-aa11");
    mkdirSync(older, { recursive: true });
    writeFileSync(join(older, "check.json"), "{}");
    expect(findCheck(out)).toBe(checkDir);
    expect(findCheck(out, "20261203-120000-esim-test-aa11")).toBe(older);
    expect(() => findCheck(out, "20261201-000000-nope-0000")).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT" }),
    );
    expect(readCheck(checkDir).checkId).toBe(CHECK);
    expect(() => readCheck(older)).toThrow(expect.objectContaining({ code: "RUN_UNREADABLE" }));
  });
});

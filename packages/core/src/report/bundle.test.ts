import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CheckExperiments,
  type CheckFixes,
  type CheckSession,
  type FixRecord,
  ReportBundleSchema,
  RunDetailSchema,
  SCHEMA_VERSION,
} from "@shakedown-dev/schemas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeCheck } from "../analyze/analysis.js";
import { exploringRun, manifest, meta } from "../analyze/fixtures.test-helpers.js";
import { fixHash } from "../experiment/verify.js";
import { writeTaskFolder } from "../generate/prove.js";
import { RunStore } from "../run-store.js";
import { listReports, readReport, readRunDetail } from "./bundle.js";

const OLD = "20261204-110000-esim-test-aa11";
const NEW = "20261205-110000-esim-test-bb22";
const RUN = "20261205-110000-price-index-r0-cccc";

let out: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "shakedown-report-"));
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

function check(checkId: string, runIds: string[]): CheckSession {
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId,
    startUrl: "https://esim.test/developers",
    startedAt: "2026-12-05T11:00:00.000Z",
    endedAt: "2026-12-05T11:30:00.000Z",
    generationId: "20261205-100000-esim-test-gg11",
    tasksRequested: 1,
    tasksAccepted: 1,
    models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    repeats: 1,
    judge: false,
    budgetUsd: 5,
    costUsd: { generation: 0.1, agents: 0.02, judge: 0, total: 0.12 },
    runs: runIds.map((runId) => ({
      runId,
      taskId: "price-index",
      model: { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
      status: "pass",
      docsPagesRead: 1,
    })),
    tasks: [],
    passRate: 1,
    docsPagesRead: 1,
    passedWithoutDocs: 0,
    skippedRuns: 0,
  };
}

/** A check folder with its check.json and its copy of the task. */
function saveCheck(checkId: string, runIds: string[] = []): string {
  const dir = join(out, "checks", checkId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "check.json"), JSON.stringify(check(checkId, runIds)));
  writeTaskFolder(join(dir, "tasks"), {
    manifest: manifest(),
    prompt: "Write index.js that prints the 3 cheapest.\n",
  });
  return dir;
}

function saveRun(runId: string): void {
  const run = exploringRun();
  const writer = new RunStore(out).create({ ...run.meta, runId });
  writer.writeTrajectory(run.steps);
  writer.writeHttp(run.http.map((h) => `${JSON.stringify(h)}\n`).join(""));
  writer.writeDiff("--- a/index.js\n+++ b/index.js\n@@ -0,0 +1 @@\n+console.log(1)\n");
  writer.finish(
    { endedAt: meta().endedAt ?? "", exitReason: "completed" },
    { ...run.verdict, runId },
  );
}

describe("readReport", () => {
  it("joins a check's files into one bundle, with null for what wasn't written yet", () => {
    saveCheck(NEW);
    const bundle = readReport(out, NEW);
    expect(ReportBundleSchema.parse(bundle)).toEqual(bundle);
    expect(bundle).toMatchObject({
      checkId: NEW,
      check: { startUrl: "https://esim.test/developers" },
      analysis: null,
      fixes: null,
      experiments: null,
      outdatedExperiments: [],
      problems: [],
    });
    expect(bundle.tasks).toEqual([
      { manifest: manifest(), prompt: "Write index.js that prints the 3 cheapest.\n" },
    ]);
  });

  it("includes the analysis once the check is analysed", async () => {
    const dir = saveCheck(NEW, [RUN]);
    saveRun(RUN);
    await analyzeCheck({
      outDir: out,
      checkDir: dir,
      check: check(NEW, [RUN]),
      classify: async () => {
        throw new Error("no run failed, so nothing is classified");
      },
      classifierModel: null,
    });
    const bundle = readReport(out, NEW);
    expect(bundle.analysis?.summaries.map((s) => s.runId)).toEqual([RUN]);
    // The fixture passes after wrong requests: a guessed pass, worth ¾ (ADR 0047).
    expect(bundle.analysis?.score?.value).toBe(75);
  });

  it("marks experiments that aren't about the fix now in fixes.json, by the CLI's rule", () => {
    const dir = saveCheck(NEW);
    const proposed = (id: string, content: string): Extract<FixRecord, { status: "proposed" }> => ({
      status: "proposed",
      id,
      findingId: id.replace(/-agents$/, ""),
      change: { kind: "agents_file", path: "AGENTS.md", content },
      verifiable: true,
      summary: "Say which endpoint to call.",
      rationale: "No run found the endpoint.",
      evidence: ["S1"],
      unknownCitations: [],
      model: "anthropic/claude-sonnet-5.5",
      costUsd: 0.01,
      cached: false,
      attempts: 1,
    });
    const current = proposed("a-agents", "Call POST /graphql.");
    const rewritten = proposed("b-agents", "Call POST /graphql with ET-Client-Name.");
    const fixes: CheckFixes = {
      schemaVersion: SCHEMA_VERSION,
      checkId: NEW,
      updatedAt: "2026-12-05T12:00:00.000Z",
      fixes: [current, rewritten, proposed("legacy-agents", "Use v3.")],
    };
    const skipped = (fixId: string, hash?: string) => ({
      status: "skipped" as const,
      fixId,
      findingId: fixId.replace(/-agents$/, ""),
      kind: "agents_file" as const,
      ...(hash === undefined ? {} : { fixHash: hash }),
      reason: "no budget left",
    });
    const experiments: CheckExperiments = {
      schemaVersion: SCHEMA_VERSION,
      checkId: NEW,
      updatedAt: "2026-12-05T12:00:00.000Z",
      experiments: [
        skipped("a-agents", fixHash(current)),
        // Run on an earlier version of b's fix.
        skipped("b-agents", fixHash(proposed("b-agents", "Call POST /graphql."))),
        // Saved before experiments carried a hash: taken at its word, as the CLI does.
        skipped("legacy-agents"),
        // Its fix is no longer in fixes.json.
        skipped("gone-agents", "0123456789abcdef"),
      ],
    };
    writeFileSync(join(dir, "fixes.json"), JSON.stringify(fixes));
    writeFileSync(join(dir, "experiments.json"), JSON.stringify(experiments));
    expect(readReport(out, NEW).outdatedExperiments).toEqual(["b-agents", "gone-agents"]);
  });

  it("still shows the rest when a file is damaged, and says which and what to do", () => {
    const dir = saveCheck(NEW);
    writeFileSync(join(dir, "fixes.json"), '{"schemaVersion":');
    writeFileSync(join(dir, "tasks", "price-index", "task.yaml"), "id: [");
    const bundle = readReport(out, NEW);
    expect(bundle.fixes).toBeNull();
    expect(bundle.tasks).toEqual([]);
    expect(bundle.problems.map((p) => p.file)).toEqual(["fixes.json", "tasks/price-index"]);
    expect(bundle.problems[0]?.hint).toMatch(/Restore it/);
  });

  it("refuses a check that doesn't exist, or an id that could leave the checks folder", () => {
    expect(() => readReport(out, NEW)).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT" }),
    );
    saveCheck(NEW);
    // The last part names a real check: the id itself must be refused.
    expect(() => readReport(out, `../elsewhere/${NEW}`)).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT" }),
    );
    expect(() => readReport(out, "../checks")).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT" }),
    );
  });
});

describe("listReports", () => {
  it("lists every check newest first, and a damaged one with its problem", () => {
    expect(listReports(out)).toEqual([]);
    saveCheck(OLD);
    const dir = saveCheck(NEW);
    writeFileSync(join(dir, "check.json"), "{}");
    const list = listReports(out);
    expect(list.map((l) => l.checkId)).toEqual([NEW, OLD]);
    expect(list[0]?.problem).toMatch(/check\.json/);
    expect(list[1]).toEqual({
      checkId: OLD,
      startUrl: "https://esim.test/developers",
      startedAt: "2026-12-05T11:00:00.000Z",
      models: ["anthropic/claude-haiku-5.5"],
      runs: 0,
      passRate: 1,
      score: null,
      costUsd: 0.12,
    });
  });
});

describe("readRunDetail", () => {
  it("returns everything saved for a run: steps, HTTP, diff and verdict", () => {
    saveRun(RUN);
    const detail = readRunDetail(out, RUN);
    expect(RunDetailSchema.parse(detail)).toEqual(detail);
    expect(detail.trajectory.length).toBeGreaterThan(0);
    expect(detail.http.length).toBeGreaterThan(0);
    expect(detail.diff).toContain("+console.log(1)");
    expect(detail.verdict?.runId).toBe(RUN);
  });

  it("refuses a run that doesn't exist, or an id that isn't one", () => {
    expect(() => readRunDetail(out, RUN)).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT" }),
    );
    expect(() => readRunDetail(out, "../../etc")).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT" }),
    );
  });
});

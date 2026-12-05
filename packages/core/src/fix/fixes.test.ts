import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CheckAnalysis,
  CheckFixesSchema,
  type CheckSession,
  type Finding,
  type FixRecord,
  SCHEMA_VERSION,
} from "@shakedown-dev/schemas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { manifest } from "../analyze/fixtures.test-helpers.js";
import { writeTaskFolder } from "../generate/prove.js";
import type { Fixer, FixInput } from "./fixer.js";
import { fixCheck, readAnalysis, readFixes, readSolution, selectFindings } from "./fixes.js";
import { DEV_URL, finding, pageMap, summary } from "./fixtures.test-helpers.js";

const GENERATION = "20261204-110000-esim-test-gg11";
const CHECK = "20261204-120000-esim-test-cc11";

let out: string;
let checkDir: string;
let generationDir: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "shakedown-fix-"));
  checkDir = join(out, "checks", CHECK);
  generationDir = join(out, "generated", GENERATION);
  mkdirSync(checkDir, { recursive: true });
  mkdirSync(generationDir, { recursive: true });
  writeTaskFolder(join(checkDir, "tasks"), {
    manifest: { ...manifest(), docsPages: [DEV_URL] },
    prompt: "Write index.js that prints the 3 cheapest.\n",
  });
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

function check(): CheckSession {
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: CHECK,
    startUrl: DEV_URL,
    startedAt: "2026-12-04T12:00:00.000Z",
    endedAt: "2026-12-04T12:30:00.000Z",
    generationId: GENERATION,
    tasksRequested: 1,
    tasksAccepted: 1,
    models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    repeats: 1,
    judge: false,
    budgetUsd: 5,
    costUsd: { generation: 0, agents: 0, judge: 0, total: 0 },
    runs: [],
    tasks: [],
    passRate: 0,
    docsPagesRead: 1,
    passedWithoutDocs: 0,
    skippedRuns: 0,
  };
}

const DEFECT = finding({
  id: "task-defect-11111111",
  category: "task_defect",
  target: { kind: "task", taskId: "price-index" },
});
const GAP = finding();
const STALE = finding({ id: "stale-example-22222222", category: "stale_example" });

function analysis(findings: Finding[]): CheckAnalysis {
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: CHECK,
    analyzedAt: "2026-12-04T13:00:00.000Z",
    classifierModel: "test/classifier",
    docsShown: true,
    costUsd: 0,
    summaries: [
      summary(),
      summary({ runId: "20261204-120000-price-index-r0-aaaa", status: "pass" }),
    ],
    classifications: [],
    findings,
    unreadable: [],
  };
}

function writePages(): void {
  writeFileSync(join(generationDir, "pages.json"), JSON.stringify(pageMap()));
}

function writeSolution(attempt: number, content: string): void {
  const dir = join(generationDir, `attempt-${attempt}`, "solutions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "price-index.json"),
    JSON.stringify({
      schemaVersion: 1,
      taskId: "price-index",
      files: [{ path: "index.js", content }],
      commands: ["node index.js"],
    }),
  );
}

/** Records what it was given, and proposes a fixed answer for any finding. */
function recording(seen: FixInput[], summaryText = "A fix"): Fixer {
  return async (input): Promise<FixRecord> => {
    seen.push(input);
    return {
      status: "proposed",
      id: `${input.finding.id}-agents`,
      findingId: input.finding.id,
      change: { kind: "agents_file", path: "AGENTS.md", content: "Read the docs.\n" },
      verifiable: true,
      summary: summaryText,
      rationale: "…",
      evidence: ["R1.S4"],
      unknownCitations: [],
      model: "test/fixer",
      costUsd: 0.01,
      cached: false,
      attempts: 1,
    };
  };
}

describe("fixCheck", () => {
  it("gives the fixer the finding's runs, its tasks with their solution, and the docs, and saves fixes.json", async () => {
    writePages();
    writeSolution(1, "old();\n");
    writeSolution(2, "fetch();\n");
    writeFileSync(
      join(generationDir, "generation.json"),
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        generationId: GENERATION,
        startUrl: DEV_URL,
        model: "m",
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
    const seen: FixInput[] = [];
    const events: string[] = [];
    const { fixes, records, path } = await fixCheck({
      outDir: out,
      checkDir,
      check: check(),
      analysis: analysis([GAP]),
      fix: recording(seen),
      now: () => new Date("2026-12-04T14:00:00.000Z"),
      onEvent: (e) =>
        events.push(
          e.type === "fixing" ? `fixing ${e.fixable}/${e.findings}` : `fixed ${e.done}/${e.of}`,
        ),
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.summaries.map((s) => s.runId)).toEqual([GAP.runs[0]?.runId]);
    expect(seen[0]?.tasks).toMatchObject([
      {
        taskId: "price-index",
        prompt: "Write index.js that prints the 3 cheapest.\n",
        docsPages: [DEV_URL],
        whyDocsNeeded: "The index lives at /price-index.json.",
        solution: { files: [{ content: "fetch();\n" }] },
      },
    ]);
    expect(seen[0]?.pageMap?.pages[0]?.url).toBe(DEV_URL);
    expect(events).toEqual(["fixing 1/1", "fixed 1/1"]);
    expect(records).toHaveLength(1);
    expect(path).toBe(join(checkDir, "fixes.json"));
    expect(CheckFixesSchema.parse(JSON.parse(readFileSync(path, "utf8")))).toEqual(fixes);
    expect(fixes).toMatchObject({ checkId: CHECK, updatedAt: "2026-12-04T14:00:00.000Z" });
    expect(readFixes(checkDir)).toEqual(fixes);
  });

  it("replaces the records it rewrites, keeps the rest, and drops findings the analysis lost", async () => {
    writePages();
    const first = await fixCheck({
      outDir: out,
      checkDir,
      check: check(),
      analysis: analysis([GAP, STALE]),
      fix: recording([], "first"),
    });
    expect(first.fixes.fixes.map((f) => f.findingId)).toEqual([GAP.id, STALE.id]);

    const second = await fixCheck({
      outDir: out,
      checkDir,
      check: check(),
      analysis: analysis([STALE, GAP]),
      fix: recording([], "second"),
      findingIds: [STALE.id],
    });
    expect(second.records.map((r) => r.findingId)).toEqual([STALE.id]);
    expect(
      second.fixes.fixes.map((f) => [f.findingId, f.status === "proposed" && f.summary]),
    ).toEqual([
      [STALE.id, "second"],
      [GAP.id, "first"],
    ]);

    const third = await fixCheck({
      outDir: out,
      checkDir,
      check: check(),
      analysis: analysis([GAP]),
      fix: recording([], "third"),
      findingIds: [],
    });
    expect(third.fixes.fixes.map((f) => f.findingId)).toEqual([GAP.id]);
  });

  it("refuses a finding id the analysis doesn't have, and names the ones it has", async () => {
    await expect(
      fixCheck({
        outDir: out,
        checkDir,
        check: check(),
        analysis: analysis([GAP]),
        fix: recording([]),
        findingIds: ["docs-gap-00000000"],
      }),
    ).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
      hint: `Its findings: ${GAP.id}.`,
    });
  });
});

describe("selectFindings", () => {
  it("takes the first fixable ones up to the limit, with the unfixable ranked above them", () => {
    const a = analysis([DEFECT, GAP, STALE]);
    expect(selectFindings(a, pageMap(), undefined, 1).map((f) => f.id)).toEqual([
      DEFECT.id,
      GAP.id,
    ]);
    expect(selectFindings(a, pageMap(), undefined, 5)).toHaveLength(3);
    expect(selectFindings(a, pageMap())).toHaveLength(3);
  });

  it("counts an agent limitation as fixable when its runs never read the docs", () => {
    const missed = finding({ id: "agent-limitation-33333333", category: "agent_limitation" });
    const read = analysis([missed, GAP]);
    expect(selectFindings(read, pageMap(), undefined, 1).map((f) => f.id)).toEqual([
      missed.id,
      GAP.id,
    ]);
    const unread = {
      ...read,
      summaries: [summary({ docs: { pagesRead: 0, llmsTxt: false, openApi: false } })],
    };
    expect(selectFindings(unread, pageMap(), undefined, 1).map((f) => f.id)).toEqual([missed.id]);
  });
});

describe("readAnalysis and readSolution", () => {
  it("says to analyse first when there's no analysis", () => {
    expect(() => readAnalysis(checkDir)).toThrow(
      expect.objectContaining({
        code: "INVALID_ARGUMENT",
        hint: "Analyse the check first: shakedown analyze",
      }),
    );
    writeFileSync(join(checkDir, "analysis.json"), JSON.stringify(analysis([GAP])));
    expect(readAnalysis(checkDir).findings[0]?.id).toBe(GAP.id);
  });

  it("reads the solution from the latest attempt that has one, and nothing when it's broken", () => {
    expect(readSolution(generationDir, "price-index")).toBeUndefined();
    writeSolution(1, "one();\n");
    mkdirSync(join(generationDir, "attempt-10"), { recursive: true });
    writeSolution(2, "two();\n");
    expect(readSolution(generationDir, "price-index")?.files[0]?.content).toBe("two();\n");
    writeFileSync(join(generationDir, "attempt-2", "solutions", "price-index.json"), "{");
    expect(readSolution(generationDir, "price-index")).toBeUndefined();
  });
});

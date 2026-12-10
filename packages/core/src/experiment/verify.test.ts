import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CheckAnalysis,
  CheckExperimentsSchema,
  type CheckFixes,
  type CheckSession,
  type ExperimentRecord,
  type Finding,
  type FixRecord,
  type HttpExchange,
  SCHEMA_VERSION,
  ShakedownConfigSchema,
  type ShakedownError,
  type Verdict,
} from "@shakedownhq/schemas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { manifest, recoveredRun } from "../analyze/fixtures.test-helpers.js";
import { summarizeRun } from "../analyze/summary.js";
import type { LoadedConfig } from "../config.js";
import { DEV_PAGE_TEXT, DEV_URL, finding, pageMap, RUN } from "../fix/fixtures.test-helpers.js";
import { writeTaskFolder } from "../generate/prove.js";
import { sha256Hex } from "../hash.js";
import {
  type FinishedRun,
  planRuns,
  type RunAllOptions,
  type RunAllResult,
} from "../orchestrator.js";
import { newRunId, RunStore } from "../run-store.js";
import { Secret } from "../secrets.js";
import {
  agentsMarker,
  EXPERIMENTS_FILE,
  experimentFor,
  readExperiments,
  SERVED_CONTENT_TYPE,
  selectFixes,
  type VerifyEvent,
  verifyCheck,
} from "./verify.js";

// verifyCheck without Docker or models: a stand-in runAll that saves real run
// folders (meta, verdict, HTTP records), scripted per arm and repeat, so
// "reached" is read from the same files a real experiment reads.

const GENERATION = "20261204-110000-esim-test-gg11";
const CHECK = "20261204-120000-esim-test-cc11";
const MODEL = { provider: "openrouter", id: "anthropic/claude-haiku-5.5" } as const;
const QUOTE = "- `/api/countries`: every country.";
const ADDED = "\n- `/price-index.json`: price per GB for every plan.";
const AGENTS = "# Notes for agents\n\nPrices per GB are at https://esim.test/price-index.json.\n";

let out: string;
let checkDir: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "shakedown-verify-"));
  checkDir = join(out, "checks", CHECK);
  const generationDir = join(out, "generated", GENERATION);
  mkdirSync(checkDir, { recursive: true });
  mkdirSync(generationDir, { recursive: true });
  writeFileSync(join(generationDir, "pages.json"), JSON.stringify(pageMap()));
  writeTaskFolder(join(checkDir, "tasks"), {
    manifest: { ...manifest(), docsPages: [DEV_URL] },
    prompt: "Write index.js that prints the 3 cheapest.\n",
  });
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

function loaded(): LoadedConfig {
  return {
    path: join(out, "shakedown.config.ts"),
    config: ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: "m/config" }] }),
    paths: { tasksDir: join(out, "tasks"), outDir: out },
    hash: "c".repeat(64),
  };
}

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
    models: [MODEL],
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

const GAP = finding();
const STALE = finding({ id: "stale-example-22222222", category: "stale_example" });
const MISLEADING = finding({ id: "misleading-error-33333333", category: "misleading_error" });

function analysis(findings: Finding[] = [GAP, STALE, MISLEADING]): CheckAnalysis {
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: CHECK,
    analyzedAt: "2026-12-04T13:00:00.000Z",
    classifierModel: "test/classifier",
    docsShown: true,
    costUsd: 0,
    summaries: [],
    classifications: [],
    findings,
    unreadable: [],
  };
}

function proposed(findingId: string, change: Extract<FixRecord, { status: "proposed" }>["change"]) {
  const suffix = { docs_patch: "patch", agents_file: "agents", error_message: "error" };
  return {
    status: "proposed",
    id: `${findingId}-${suffix[change.kind]}`,
    findingId,
    change,
    verifiable: change.kind !== "error_message",
    summary: "A fix",
    rationale: "…",
    evidence: ["R1.S4"],
    unknownCitations: [],
    model: "test/fixer",
    costUsd: 0.01,
    cached: false,
    attempts: 1,
  } satisfies FixRecord;
}

const PATCH = proposed(GAP.id, {
  kind: "docs_patch",
  pageUrl: DEV_URL,
  pageHash: sha256Hex(DEV_PAGE_TEXT),
  edits: [{ op: "insert_after", quote: QUOTE, text: ADDED }],
  diff: "@@ …",
});
const AGENTS_FIX = proposed(STALE.id, { kind: "agents_file", path: "AGENTS.md", content: AGENTS });
const ERROR_FIX = proposed(MISLEADING.id, {
  kind: "error_message",
  request: "GET /api/prices",
  current: "404",
  proposed: "Prices are at /price-index.json",
});

function fixes(records: FixRecord[] = [PATCH, AGENTS_FIX, ERROR_FIX]): CheckFixes {
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: CHECK,
    updatedAt: "2026-12-04T13:10:00.000Z",
    fixes: records,
  };
}

/** `workedAround`: the run reads the docs, then the package source, and says they differ (ADR 0078). */
/** `recovered`: the API refused GET /price-index.json with a 406 before it succeeded (ADR 0079). */
type Outcome = {
  status: Verdict["status"];
  reached?: boolean;
  workedAround?: boolean;
  recovered?: boolean;
};
type Script = (arm: "baseline" | "fix", repeat: number) => Outcome;

/** Saves a run folder per planned run, as runAll would, and returns the scripted verdicts. */
function fakeRunAll(script: Script, calls: RunAllOptions[] = [], costPerRun = 0.01) {
  return async (options: RunAllOptions): Promise<RunAllResult> => {
    calls.push(options);
    const store = new RunStore(options.loaded.paths.outDir);
    const plan = planRuns(options.tasks, options.loaded.config, options.arms);
    const runs = plan.map((run): FinishedRun => {
      const arm = run.arm?.experiment.arm ?? "baseline";
      const {
        status,
        reached = true,
        workedAround = false,
        recovered = false,
      } = script(arm, run.repeatIndex);
      const runId = newRunId(run.task.manifest.id, run.repeatIndex, new Date(), arm);
      const writer = store.create({
        schemaVersion: SCHEMA_VERSION,
        runId,
        taskId: run.task.manifest.id,
        taskVersion: 1,
        taskHash: run.task.hash,
        agent: { name: "opencode", version: "1.19.6" },
        model: run.model,
        repeatIndex: run.repeatIndex,
        configHash: options.loaded.hash,
        shakedownVersion: "0.0.0",
        startedAt: "2026-12-04T14:00:00.000Z",
        ...(run.arm === undefined ? {} : { experiment: run.arm.experiment }),
      });
      const http: HttpExchange[] = [];
      const record = (overrides: Partial<HttpExchange>): HttpExchange => ({
        id: String(http.length),
        startedAt: "2026-12-04T14:00:01.000Z",
        durationMs: 3,
        category: "target",
        request: { method: "GET", url: DEV_URL, host: "esim.test", headers: {} },
        response: { status: 200, headers: {} },
        ...overrides,
      });
      const file = run.arm?.files?.[0];
      // The model request carries the system prompt, AGENTS.md included, as JSON.
      http.push(
        record({
          category: "llm",
          request: {
            method: "POST",
            url: "https://openrouter.ai/api/v1/chat/completions",
            host: "openrouter.ai",
            headers: {},
            body: {
              text: JSON.stringify({
                messages: [
                  { role: "system", content: `You are OpenCode.\n${file?.content ?? ""}` },
                ],
              }),
              totalBytes: 100,
              truncated: false,
            },
          },
        }),
      );
      if (reached && run.arm?.serve !== undefined) {
        http.push(record({ served: { label: arm } }));
      }
      if (recovered) {
        const index = "https://esim.test/price-index.json";
        http.push(
          record({
            startedAt: "2026-12-04T14:00:01.600Z",
            request: { method: "GET", url: index, host: "esim.test", headers: {} },
            response: { status: 406, headers: {} },
          }),
          record({
            startedAt: "2026-12-04T14:00:01.700Z",
            request: { method: "GET", url: index, host: "esim.test", headers: {} },
          }),
        );
      }
      if (workedAround) {
        http.push(record({ startedAt: "2026-12-04T14:00:01.500Z" })); // the docs page
        writer.writeTrajectory([
          {
            index: 0,
            at: "2026-12-04T14:00:02.000Z",
            kind: "shell",
            command: "cat node_modules/esim-sdk/index.js",
          },
          {
            index: 1,
            at: "2026-12-04T14:00:03.000Z",
            kind: "message",
            role: "assistant",
            text: "The docs and the SDK disagree, so I'll follow the SDK.",
          },
        ]);
      }
      writer.writeHttp(http.map((h) => `${JSON.stringify(h)}\n`).join(""));
      const verdict: Verdict = {
        schemaVersion: SCHEMA_VERSION,
        runId,
        status,
        reasons: [],
        checks: [],
      };
      writer.finish({ endedAt: "2026-12-04T14:01:00.000Z", exitReason: "completed" }, verdict);
      return {
        runId,
        run,
        exitReason: status === "error" ? "infra_error" : "completed",
        verdict,
        costUsd: costPerRun,
        judgeCostUsd: 0,
        durationMs: 1,
      };
    });
    return {
      runs,
      skipped: 0,
      totalCostUsd: runs.length * costPerRun,
      totalJudgeCostUsd: 0,
    };
  };
}

const secrets = [
  {
    secret: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
    hosts: ["openrouter.ai"],
    methods: "any" as const,
  },
];

function options(overrides: Partial<Parameters<typeof verifyCheck>[0]> = {}) {
  return {
    outDir: out,
    checkDir,
    check: check(),
    analysis: analysis(),
    fixes: fixes(),
    loaded: loaded(),
    secrets,
    budgetUsd: 3,
    now: () => new Date("2026-12-04T14:00:00.000Z"),
    ...overrides,
  };
}

const only = <S extends ExperimentRecord["status"]>(r: ExperimentRecord | undefined, s: S) => {
  if (r?.status !== s) throw new Error(`expected ${s}, got ${r?.status}`);
  return r as Extract<ExperimentRecord, { status: S }>;
};

describe("verifyCheck", () => {
  it("serves the page as read to the baseline and patched to the fix, alternating, and measures the lift", async () => {
    const calls: RunAllOptions[] = [];
    const events: VerifyEvent[] = [];
    const result = await verifyCheck(
      options({
        fixes: fixes([PATCH]),
        runAll: fakeRunAll((arm) => ({ status: arm === "fix" ? "pass" : "fail" }), calls),
        onEvent: (e) => events.push(e),
      }),
    );

    const [call] = calls;
    expect(call?.loaded.config.models).toEqual([MODEL]); // the check's models, not the config's
    expect(call?.loaded.config.repeats).toBe(5);
    expect(call?.loaded.config.budget.maxUsdTotal).toBe(3);
    expect(call?.tasks.map((t) => t.manifest.id)).toEqual(["price-index"]);
    const [baseline, fix] = call?.arms ?? [];
    expect(baseline?.serve).toEqual([
      { url: DEV_URL, body: DEV_PAGE_TEXT, contentType: SERVED_CONTENT_TYPE },
    ]);
    expect(fix?.serve?.[0]?.body).toBe(DEV_PAGE_TEXT.replace(QUOTE, `${QUOTE}${ADDED}`));
    expect(fix?.files).toBeUndefined();
    expect(baseline?.experiment).toEqual({
      id: `20261204-140000-${PATCH.id}`,
      fixId: PATCH.id,
      arm: "baseline",
    });

    const record = only(result.records[0], "measured");
    expect(record).toMatchObject({
      fixId: PATCH.id,
      findingId: GAP.id,
      kind: "docs_patch",
      repeats: 5,
      sameTasks: true,
      baseline: { passed: 0, counted: 5, errors: 0, reached: 5 },
      fix: { passed: 5, counted: 5, errors: 0, reached: 5 },
      outcome: "improved",
      reliable: true,
      costUsd: 0.1,
    });
    expect(record.lift?.lift).toBe(1);
    expect(record.lift?.low).toBeGreaterThan(0);
    expect(record.tasks).toEqual([
      { taskId: "price-index", baseline: record.baseline, fix: record.fix },
    ]);
    expect(record.fix.runIds.every((id) => id.includes("-fix-"))).toBe(true);
    expect(result.costUsd).toBeCloseTo(0.1);

    const saved = CheckExperimentsSchema.parse(
      JSON.parse(readFileSync(join(checkDir, EXPERIMENTS_FILE), "utf8")),
    );
    expect(saved.experiments).toEqual([record]);
    expect(events.map((e) => e.type)).toEqual(["verifying", "experiment", "verified"]);
    expect(events[1]).toMatchObject({ runs: 10, tasks: 1, budgetUsd: 3 });
  });

  it("for docs that contradict the code, counts only passes that didn't work around them (ADR 0078)", async () => {
    const contradicted = finding({
      id: "docs-contradict-code-44444444",
      category: "docs_contradict_code",
    });
    const fix = { ...PATCH, id: `${contradicted.id}-patch`, findingId: contradicted.id };
    const result = await verifyCheck(
      options({
        analysis: analysis([contradicted]),
        fixes: fixes([fix]),
        // Every run passes; only the baseline's had to work around the page.
        runAll: fakeRunAll((arm) => ({ status: "pass", workedAround: arm === "baseline" })),
      }),
    );
    const record = only(result.records[0], "measured");
    expect(record).toMatchObject({
      measure: "pass_without_workaround",
      baseline: { passed: 0, counted: 5 },
      fix: { passed: 5, counted: 5 },
      outcome: "improved",
    });
  });

  it("for errors passes recovered from, counts only passes that didn't hit them (ADR 0079)", async () => {
    const summary = { ...summarizeRun(recoveredRun()), runId: RUN };
    const result = await verifyCheck(
      options({
        analysis: { ...analysis([GAP]), summaries: [summary] },
        fixes: fixes([PATCH]),
        // Every run passes; only the baseline's hit the 406 first.
        runAll: fakeRunAll((arm) => ({ status: "pass", recovered: arm === "baseline" })),
      }),
    );
    expect(only(result.records[0], "measured")).toMatchObject({
      measure: "pass_without_recovered_error",
      baseline: { passed: 0, counted: 5 },
      fix: { passed: 5, counted: 5 },
      outcome: "improved",
    });
  });

  it("counts every pass for other findings, whatever the agent read", async () => {
    const result = await verifyCheck(
      options({
        fixes: fixes([PATCH]),
        runAll: fakeRunAll(() => ({ status: "pass", workedAround: true })),
      }),
    );
    expect(only(result.records[0], "measured")).toMatchObject({
      measure: "pass",
      baseline: { passed: 5 },
      fix: { passed: 5 },
    });
  });

  it("calls a lift inconclusive unless it holds across repeats", async () => {
    const result = await verifyCheck(
      options({
        fixes: fixes([PATCH]),
        // 1/5 against 3/5: +40 points, and mostly luck.
        runAll: fakeRunAll((arm, n) => ({
          status: (arm === "fix" ? n < 3 : n < 1) ? "pass" : "fail",
        })),
      }),
    );
    const record = only(result.records[0], "measured");
    expect(record.lift?.lift).toBeCloseTo(0.4);
    expect(record.lift?.low).toBeLessThan(0);
    expect(record).toMatchObject({ outcome: "inconclusive", reliable: false });
  });

  it("leaves infrastructure errors out of the rates and counts runs that never met the fix", async () => {
    const result = await verifyCheck(
      options({
        fixes: fixes([PATCH]),
        runAll: fakeRunAll((arm, n) => {
          if (n === 4) return { status: "error" };
          return { status: arm === "fix" ? "pass" : "fail", reached: n !== 0 };
        }),
      }),
    );
    const record = only(result.records[0], "measured");
    expect(record.baseline).toMatchObject({ passed: 0, counted: 4, errors: 1, reached: 3 });
    expect(record.fix).toMatchObject({ passed: 4, counted: 4, errors: 1, reached: 3 });
    expect(record.baseline.runIds).toHaveLength(5);
    expect(record.lift?.lift).toBe(1);
  });

  it("puts an AGENTS.md in the fix arm's workspace only, and finds its text in the model's requests", async () => {
    const calls: RunAllOptions[] = [];
    const result = await verifyCheck(
      options({
        fixes: fixes([AGENTS_FIX]),
        runAll: fakeRunAll((arm) => ({ status: arm === "fix" ? "pass" : "fail" }), calls),
      }),
    );
    const [baseline, fix] = calls[0]?.arms ?? [];
    expect(baseline?.files).toBeUndefined();
    expect(baseline?.serve).toBeUndefined();
    expect(fix?.files).toEqual([{ name: "AGENTS.md", content: AGENTS }]);
    const record = only(result.records[0], "measured");
    expect(record.kind).toBe("agents_file");
    expect(record.baseline.reached).toBe(0);
    expect(record.fix.reached).toBe(5);
  });

  it("runs nothing for an error message, or a patch whose page changed or no longer applies", async () => {
    const calls: RunAllOptions[] = [];
    const changed = {
      ...PATCH,
      id: "docs-gap-changed-patch",
      change: { ...PATCH.change, pageHash: "f".repeat(64) },
    };
    const stale = {
      ...PATCH,
      id: "docs-gap-stale-patch",
      change: {
        ...PATCH.change,
        edits: [{ op: "replace" as const, quote: "not on the page", text: "x" }],
      },
    };
    const result = await verifyCheck(
      options({
        fixes: fixes([ERROR_FIX, changed, stale]),
        runAll: fakeRunAll(() => ({ status: "pass" }), calls),
      }),
    );
    expect(calls).toHaveLength(0);
    expect(result.records.map((r) => [r.status, "reason" in r ? r.reason : ""])).toEqual([
      ["not_verifiable", expect.stringContaining("error message")],
      ["skipped", expect.stringContaining("write the fix again")],
      ["skipped", expect.stringContaining("the edits no longer apply")],
    ]);
  });

  it("gives each experiment an equal share of what's left, and skips once nothing is", async () => {
    const calls: RunAllOptions[] = [];
    const result = await verifyCheck(
      options({
        fixes: fixes([PATCH, AGENTS_FIX]),
        budgetUsd: 1,
        // The first experiment overspends its share: 10 runs at $0.10.
        runAll: fakeRunAll(() => ({ status: "pass" }), calls, 0.1),
      }),
    );
    expect(calls.map((c) => c.loaded.config.budget.maxUsdTotal)).toEqual([0.5]);
    expect(result.records.map((r) => r.status)).toEqual(["measured", "skipped"]);
    expect(only(result.records[1], "skipped").reason).toBe("no budget left for this experiment");
  });

  it("replaces only the records of the fixes it verified, in fix order", async () => {
    const pass = fakeRunAll(() => ({ status: "pass" }));
    await verifyCheck(options({ fixes: fixes([PATCH, AGENTS_FIX]), runAll: pass }));
    const first = readExperiments(checkDir)?.experiments;
    await verifyCheck(
      options({
        fixes: fixes([PATCH, AGENTS_FIX]),
        fixIds: [AGENTS_FIX.id],
        runAll: fakeRunAll(() => ({ status: "fail" })),
      }),
    );
    const second = readExperiments(checkDir)?.experiments ?? [];
    expect(second.map((r) => r.fixId)).toEqual([PATCH.id, AGENTS_FIX.id]);
    expect(second[0]).toEqual(first?.[0]);
    expect(only(second[1], "measured").fix.passed).toBe(0);
  });

  it("drops an experiment once its fix is written again with different text, though the id is the same", async () => {
    await verifyCheck(
      options({
        fixes: fixes([PATCH, AGENTS_FIX]),
        runAll: fakeRunAll(() => ({ status: "pass" })),
      }),
    );
    const rewritten = {
      ...AGENTS_FIX,
      change: { ...AGENTS_FIX.change, content: `${AGENTS}More.\n` },
    };
    expect(rewritten.id).toBe(AGENTS_FIX.id);
    const earlier = readExperiments(checkDir)?.experiments ?? [];
    expect(experimentFor(AGENTS_FIX, earlier)?.status).toBe("measured");
    expect(experimentFor(rewritten, earlier)).toBeUndefined();
    // An unchanged fix keeps its record; records saved before fixHash still count.
    const { fixHash: _, ...old } = earlier[1] as ExperimentRecord;
    expect(experimentFor(rewritten, [old as ExperimentRecord])?.fixId).toBe(AGENTS_FIX.id);

    // Verifying another fix rewrites the file without the stale record.
    await verifyCheck(
      options({
        fixes: fixes([PATCH, rewritten]),
        fixIds: [PATCH.id],
        runAll: fakeRunAll(() => ({ status: "pass" })),
      }),
    );
    expect(readExperiments(checkDir)?.experiments.map((r) => r.fixId)).toEqual([PATCH.id]);
  });
});

describe("selectFixes", () => {
  it("names the check's proposed fixes when asked for one it doesn't have", () => {
    expect(() => selectFixes(fixes(), ["docs-gap-00000000-patch"])).toThrow(
      expect.objectContaining({
        code: "INVALID_ARGUMENT",
        hint: `Its proposed fixes: ${PATCH.id}, ${AGENTS_FIX.id}, ${ERROR_FIX.id}.`,
      }) as ShakedownError,
    );
    expect(selectFixes(fixes(), undefined, 2).map((f) => f.id)).toEqual([PATCH.id, AGENTS_FIX.id]);
  });
});

describe("agentsMarker", () => {
  it("is the longest line, as it appears inside a JSON request body", () => {
    expect(agentsMarker(AGENTS)).toBe("Prices per GB are at https://esim.test/price-index.json.");
    expect(agentsMarker('Use "quotes".\n')).toBe('Use \\"quotes\\".');
  });
});

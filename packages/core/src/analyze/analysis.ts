import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type CheckAnalysis,
  CheckAnalysisSchema,
  type CheckSession,
  CheckSessionSchema,
  type Generation,
  type PageMap,
  PageMapSchema,
  parseOrThrow,
  type RunClassification,
  type RunSummary,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedownhq/schemas";
import { writeAtomic } from "../atomic-write.js";
import { CHECK_FILE, CHECKS_DIR } from "../check-session/session.js";
import { GENERATED_DIR, PAGES_FILE } from "../generate/generation.js";
import { readGeneration } from "../generate/review.js";
import { readJsonFile } from "../json-file.js";
import { mapLimit } from "../map-limit.js";
import { RunStore } from "../run-store.js";
import { loadTask } from "../tasks.js";
import type { RunClassifier } from "./classifier.js";
import { clusterFindings } from "./findings.js";
import { shakedownScore } from "./score.js";
import { summarizeRun } from "./summary.js";

// `shakedown analyze` (ADR 0040): a check's runs, summarized (ADR 0037),
// failures classified (ADR 0038) and grouped into findings (ADR 0039), saved as
//
//   <outDir>/checks/<checkId>/analysis.json
//
// Analysing again replaces the file. The classifier's answers are cached, so a
// second analysis of the same runs costs nothing.

export const ANALYSIS_FILE = "analysis.json";
/** Classifier calls at the same time. */
export const ANALYSIS_CONCURRENCY = 4;

export type AnalysisEvent =
  | { type: "summarized"; runs: number; failed: number; unreadable: number }
  | { type: "classified"; classification: RunClassification; done: number; of: number };

export interface AnalyzeCheckOptions {
  /** Where runs, generations and checks live: `.shakedown`. */
  outDir: string;
  /** `<outDir>/checks/<checkId>/` */
  checkDir: string;
  check: CheckSession;
  classify: RunClassifier;
  /** The classifier's model, or null when only the rules run. */
  classifierModel: string | null;
  now?: () => Date;
  onEvent?: (event: AnalysisEvent) => void;
}

export interface CheckAnalysisResult {
  analysis: CheckAnalysis;
  /** The analysis file's path. */
  path: string;
}

/**
 * Summarizes every run of the check, classifies the failed ones, groups them
 * into findings and writes `analysis.json`. A run whose files or task can't be
 * read is listed in `unreadable` instead of stopping the analysis.
 *
 * @throws ShakedownError `RUN_UNREADABLE` when the check's page map exists but
 *   can't be parsed; as the classifier does for bugs and the secret guard
 */
export async function analyzeCheck(options: AnalyzeCheckOptions): Promise<CheckAnalysisResult> {
  const { outDir, checkDir, check } = options;
  const now = options.now ?? (() => new Date());
  const emit = options.onEvent ?? (() => {});
  const store = new RunStore(outDir);
  const generationDir = join(outDir, GENERATED_DIR, check.generationId);
  const pageMap = readPageMap(join(generationDir, PAGES_FILE));
  const generation = existsSync(join(generationDir, "generation.json"))
    ? readGeneration(generationDir)
    : undefined;

  type Loaded = Omit<Parameters<RunClassifier>[0], "pageMap">;
  const summaries: RunSummary[] = [];
  const failed: Loaded[] = [];
  const unreadable: CheckAnalysis["unreadable"] = [];
  for (const run of check.runs) {
    try {
      const task = loadTask(join(checkDir, "tasks", run.taskId));
      const { meta, verdict } = store.read(run.runId);
      if (verdict === undefined) throw new Error("the run has no verdict");
      const steps = store.readTrajectory(run.runId);
      const http = store.readHttp(run.runId);
      const summary = summarizeRun({ meta, verdict, manifest: task.manifest, steps, http });
      summaries.push(summary);
      if (summary.status === "fail" || summary.status === "incomplete") {
        const why = whyDocsNeeded(generation, run.taskId);
        failed.push({
          summary,
          manifest: task.manifest,
          prompt: task.prompt,
          steps,
          http,
          ...(why === undefined ? {} : { whyDocsNeeded: why }),
        });
      }
    } catch (error) {
      if (error instanceof ShakedownError && error.category === "internal") throw error;
      unreadable.push({
        runId: run.runId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  emit({
    type: "summarized",
    runs: summaries.length,
    failed: failed.length,
    unreadable: unreadable.length,
  });

  // One run of each task and model in turn, so a budget that runs out leaves
  // every task with some runs classified (ADR 0044). Results keep run order.
  const order = inTurn(failed, (f) => `${f.summary.taskId}\u0000${f.summary.model}`);
  let done = 0;
  const classified = await mapLimit(order, ANALYSIS_CONCURRENCY, async (i) => {
    const input = failed[i] as Loaded;
    const classification = await options.classify(
      pageMap === undefined ? input : { ...input, pageMap },
    );
    done += 1;
    emit({ type: "classified", classification, done, of: failed.length });
    return classification;
  });
  const classifications = new Array<(typeof classified)[number]>(failed.length);
  order.forEach((i, k) => {
    classifications[i] = classified[k] as (typeof classified)[number];
  });

  const runsPerTask: Record<string, number> = {};
  for (const s of summaries) runsPerTask[s.taskId] = (runsPerTask[s.taskId] ?? 0) + 1;
  // Passes that worked around wrong docs (ADR 0078), or recovered from an API
  // error the docs should have prevented (ADR 0079), become findings by rule.
  // They stay out of `classifications`, which is the failed runs'.
  const { findings } = clusterFindings(
    [...classifications, ...summaries.flatMap(workaround), ...summaries.flatMap(recovered)],
    { runsPerTask },
  );

  const analysis = CheckAnalysisSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    checkId: check.checkId,
    analyzedAt: now().toISOString(),
    classifierModel: options.classifierModel,
    docsShown: pageMap !== undefined,
    costUsd: classifications.reduce(
      (sum, c) => sum + (c.status === "classified" ? c.costUsd : 0),
      0,
    ),
    summaries,
    classifications,
    findings,
    unreadable,
    score: shakedownScore(summaries, classifications),
  });
  const path = join(checkDir, ANALYSIS_FILE);
  writeAtomic(path, `${JSON.stringify(analysis, null, 2)}\n`);
  return { analysis, path };
}

/** A worked-around pass as a rule classification, so it groups by its page like any finding. */
function workaround(summary: RunSummary): RunClassification[] {
  const found = summary.workedAround;
  if (summary.status !== "pass" || found === undefined) return [];
  return [
    {
      status: "classified",
      runId: summary.runId,
      taskId: summary.taskId,
      category: "docs_contradict_code",
      confidence: "high",
      source: "rule",
      rule: "worked_around",
      rootCause: found.quote,
      explanation: `The agent read ${found.sourceFile}, said the docs and the code differ, and passed by following the code.`,
      evidence: [`S${found.step}`],
      ...(found.page === undefined ? {} : { docsPage: found.page }),
      failureStep: found.step,
      unknownCitations: [],
      costUsd: 0,
      cached: false,
    },
  ];
}

/**
 * A pass's recovered errors as docs-gap classifications, one per endpoint, so
 * they group by the page that covers the endpoint (ADR 0079). A pass that
 * worked around wrong docs has a stronger finding already, so it adds none.
 */
export function recovered(summary: RunSummary): RunClassification[] {
  if (summary.status !== "pass" || summary.workedAround !== undefined) return [];
  return (summary.recoveredErrors ?? []).map((r) => ({
    status: "classified",
    runId: summary.runId,
    taskId: summary.taskId,
    category: "docs_gap",
    confidence: "medium",
    source: "rule",
    rule: "recovered_error",
    rootCause: `${r.method} ${r.endpoint} answered ${r.status}${r.code === undefined ? "" : ` ${r.code}`} before agents got it right: "${r.message}"`,
    explanation:
      "The agent passed only after the API's error told it what the docs didn't: the docs page should say it up front.",
    evidence: r.step === undefined ? [] : [`S${r.step}`],
    ...(r.page === undefined ? {} : { docsPage: r.page }),
    ...(r.step === undefined ? {} : { failureStep: r.step }),
    unknownCitations: [],
    costUsd: 0,
    cached: false,
  }));
}

function readPageMap(path: string): PageMap | undefined {
  if (!existsSync(path)) return undefined;
  const raw = readJsonFile(path);
  return parseOrThrow(PageMapSchema, raw, { code: "RUN_UNREADABLE", source: path });
}

function whyDocsNeeded(generation: Generation | undefined, taskId: string): string | undefined {
  return generation?.tasks.find((t) => t.taskId === taskId)?.whyDocsNeeded;
}

/** `<outDir>/checks/<id>/`, or the newest check's when no id is given. */
export function findCheck(outDir: string, id?: string): string {
  const root = join(outDir, CHECKS_DIR);
  const hint = "Run a check first: shakedown check <url>";
  if (id !== undefined) {
    const dir = join(root, basename(id));
    if (!existsSync(join(dir, CHECK_FILE))) {
      throw new ShakedownError("INVALID_ARGUMENT", `no check ${id} in ${root}`, { hint });
    }
    return dir;
  }
  const ids = existsSync(root)
    ? readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && existsSync(join(root, e.name, CHECK_FILE)))
        .map((e) => e.name)
        .sort()
    : [];
  const newest = ids.at(-1);
  if (newest === undefined) {
    throw new ShakedownError("INVALID_ARGUMENT", `no checks in ${outDir}`, { hint });
  }
  return join(root, newest);
}

export function readCheck(dir: string): CheckSession {
  const path = join(dir, CHECK_FILE);
  const raw = readJsonFile(path);
  return parseOrThrow(CheckSessionSchema, raw, { code: "RUN_UNREADABLE", source: path });
}

/**
 * The items' indexes, taking one from each group in turn: the first of every
 * group in the order groups first appear, then the second of each, and so on.
 */
export function inTurn<T>(items: readonly T[], groupOf: (item: T) => string): number[] {
  const groups = new Map<string, number[]>();
  items.forEach((item, i) => {
    const key = groupOf(item);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [i]);
    else group.push(i);
  });
  const order: number[] = [];
  const queues = [...groups.values()];
  for (let round = 0; order.length < items.length; round++) {
    for (const queue of queues) {
      const i = queue[round];
      if (i !== undefined) order.push(i);
    }
  }
  return order;
}

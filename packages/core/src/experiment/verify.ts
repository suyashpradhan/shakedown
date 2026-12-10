import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DockerCliOptions } from "@shakedownhq/runner";
import {
  type ArmTally,
  type CheckAnalysis,
  type CheckExperiments,
  CheckExperimentsSchema,
  type CheckFixes,
  type CheckSession,
  type ExperimentRecord,
  type FixRecord,
  type HttpExchange,
  type PageMap,
  PageMapSchema,
  parseOrThrow,
  type RunSummary,
  SCHEMA_VERSION,
  ShakedownError,
  type TrajectoryStep,
} from "@shakedownhq/schemas";
import { recoveredErrors } from "../analyze/recovered.js";
import { workedAround } from "../analyze/worked-around.js";
import { writeAtomic } from "../atomic-write.js";
import type { LoadedConfig } from "../config.js";
import { applyEdits } from "../fix/edits.js";
import { GENERATED_DIR, PAGES_FILE } from "../generate/generation.js";
import { canonicalJson, sha256Hex } from "../hash.js";
import { readJsonFile } from "../json-file.js";
import { configuredModel } from "../model-providers.js";
import {
  type RunAllOptions,
  type RunAllResult,
  type RunArm,
  type RunEvent,
  runAll,
} from "../orchestrator.js";
import { RunStore } from "../run-store.js";
import type { ResolvedSecret } from "../secrets.js";
import { loadTask, type Task } from "../tasks.js";
import { liftBetween, outcomeOf } from "./stats.js";

// `shakedown verify` (ADR 0042): each proposed fix's tasks re-run in two arms,
// alternating, and the lift measured in code. Saved as
//
//   <outDir>/checks/<checkId>/experiments.json
//
// - A docs patch: the proxy serves the page in both arms, as Shakedown read it
//   (baseline) and with the edits applied (fix), so only the fix differs.
// - An AGENTS.md: the fix arm's workspace has it; the baseline's doesn't.
// - An error message lives in the product: it can't be verified this way.

export const EXPERIMENTS_FILE = "experiments.json";
/** Runs per task, model and arm. With 5, 0/5 → 3/5 is reliable and 1/5 → 3/5 isn't. */
export const VERIFY_REPEATS = 5;
/** Both arms get the page as markdown, the form the fix was written in. */
export const SERVED_CONTENT_TYPE = "text/markdown; charset=utf-8";

type ProposedFix = Extract<FixRecord, { status: "proposed" }>;

export type VerifyEvent =
  | { type: "verifying"; fixes: number }
  | { type: "experiment"; fixId: string; tasks: number; runs: number; budgetUsd: number }
  | { type: "run"; fixId: string; event: RunEvent }
  | { type: "verified"; record: ExperimentRecord; done: number; of: number };

export interface VerifyCheckOptions {
  /** Where runs, generations and checks live: `.shakedown`. */
  outDir: string;
  /** `<outDir>/checks/<checkId>/` */
  checkDir: string;
  check: CheckSession;
  analysis: CheckAnalysis;
  fixes: CheckFixes;
  /** The config runs use; its models and repeats are replaced by the check's models and `repeats`. */
  loaded: LoadedConfig;
  secrets: readonly ResolvedSecret[];
  /** For every experiment together. Each gets an equal share of what's left. */
  budgetUsd: number;
  /** Default VERIFY_REPEATS. */
  repeats?: number;
  /** Only these fixes. Default: every proposed fix. */
  fixIds?: readonly string[];
  /** At most this many proposed fixes, in fix order. */
  limit?: number;
  concurrency?: number;
  labels?: Readonly<Record<string, string>>;
  docker?: DockerCliOptions;
  /** Tests pass a stand-in. */
  runAll?: (options: RunAllOptions) => Promise<RunAllResult>;
  now?: () => Date;
  onEvent?: (event: VerifyEvent) => void;
  /** Stops the experiments' runs: verifyCheck throws ABORTED. */
  signal?: AbortSignal;
}

export interface CheckExperimentsResult {
  experiments: CheckExperiments;
  /** The records written this time, in fix order. */
  records: ExperimentRecord[];
  path: string;
  costUsd: number;
}

/**
 * Runs an experiment for each chosen fix and saves the results to `experiments.json`.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` for a fix id that isn't a proposed fix;
 *   `RUN_UNREADABLE` when the page map or an earlier `experiments.json` can't be parsed;
 *   as `runAll` does for Docker failures
 */
export async function verifyCheck(options: VerifyCheckOptions): Promise<CheckExperimentsResult> {
  const { outDir, checkDir, check, analysis } = options;
  const now = options.now ?? (() => new Date());
  const emit = options.onEvent ?? (() => {});
  const repeats = options.repeats ?? VERIFY_REPEATS;
  const pageMap = readPageMap(join(outDir, GENERATED_DIR, check.generationId, PAGES_FILE));
  const store = new RunStore(outDir);

  const chosen = selectFixes(options.fixes, options.fixIds, options.limit);
  emit({ type: "verifying", fixes: chosen.length });

  const plans = chosen.map((fix) => ({ fix, plan: planExperiment(fix, pageMap) }));
  let runnable = plans.filter((p) => p.plan.kind === "arms").length;
  let leftUsd = options.budgetUsd;
  let costUsd = 0;
  const records: ExperimentRecord[] = [];
  for (const { fix, plan } of plans) {
    const kind = fix.change.kind;
    const base = { fixId: fix.id, findingId: fix.findingId, kind, fixHash: fixHash(fix) };
    let record: ExperimentRecord;
    if (plan.kind !== "arms") {
      record = { status: plan.kind, ...base, reason: plan.reason };
    } else {
      runnable -= 1;
      const shareUsd = leftUsd / (runnable + 1);
      const tasks = findingTasks(analysis, fix, checkDir);
      if (typeof tasks === "string") {
        record = { status: "skipped", ...base, reason: tasks };
      } else if (shareUsd <= 0) {
        record = { status: "skipped", ...base, reason: "no budget left for this experiment" };
      } else {
        const startedAt = now();
        const experimentId = `${stampOf(startedAt)}-${fix.id}`;
        const arms = plan.arms.map(
          (arm): RunArm => ({ ...arm, experiment: { ...arm.experiment, id: experimentId } }),
        );
        emit({
          type: "experiment",
          fixId: fix.id,
          tasks: tasks.length,
          runs: tasks.length * check.models.length * repeats * arms.length,
          budgetUsd: shareUsd,
        });
        const result = await (options.runAll ?? runAll)({
          loaded: {
            ...options.loaded,
            config: {
              ...options.loaded.config,
              models: check.models.map((m) => configuredModel(m, options.loaded.config.models)),
              repeats,
              budget: {
                maxUsdTotal: shareUsd,
                maxUsdPerRun: Math.min(options.loaded.config.budget.maxUsdPerRun, shareUsd),
              },
            },
          },
          tasks,
          secrets: options.secrets,
          arms,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
          ...(options.labels === undefined ? {} : { labels: options.labels }),
          ...(options.docker === undefined ? {} : { docker: options.docker }),
          onEvent: (event) => emit({ type: "run", fixId: fix.id, event }),
        });
        leftUsd -= result.totalCostUsd;
        costUsd += result.totalCostUsd;
        // A docs_contradict_code finding's runs already passed: what the fix
        // must change is whether agents still have to work around the page (ADR 0078).
        const finding = analysis.findings.find((f) => f.id === fix.findingId);
        const contradicted = finding?.category === "docs_contradict_code";
        // Likewise for passes that recovered from an API error (ADR 0079): the
        // fix must spare agents those errors.
        const errorKeys = recoveredKeys(
          analysis.summaries,
          finding?.runs.map((r) => r.runId) ?? [],
        );
        const measure = contradicted
          ? "pass_without_workaround"
          : errorKeys.size > 0
            ? "pass_without_recovered_error"
            : "pass";
        record = measured({
          ...base,
          experimentId,
          check,
          repeats,
          tasks,
          result,
          measure,
          succeeded: (runId, docsUrl) => {
            if (measure === "pass_without_workaround") {
              return (
                workedAround({
                  trajectory: readTrajectory(store, runId),
                  http: readHttp(store, runId),
                  docsUrl,
                }) === undefined
              );
            }
            if (measure === "pass_without_recovered_error") {
              return !recoveredErrors(readHttp(store, runId), docsUrl).some((r) =>
                errorKeys.has(`${r.method} ${r.endpoint}`),
              );
            }
            return true;
          },
          reached: (runId, arm) => plan.reached(readHttp(store, runId), arm),
          startedAt,
          endedAt: now(),
        });
      }
    }
    records.push(record);
    emit({ type: "verified", record, done: records.length, of: plans.length });
  }

  const path = join(checkDir, EXPERIMENTS_FILE);
  const earlier = readExperiments(checkDir);
  const byFix = new Map(earlier?.experiments.map((r) => [r.fixId, r]));
  for (const record of records) byFix.set(record.fixId, record);
  // In fix order; records for fixes that are gone, or were written again since, are dropped.
  const experiments = CheckExperimentsSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    checkId: check.checkId,
    updatedAt: now().toISOString(),
    experiments: options.fixes.fixes.flatMap((f) => {
      if (f.status !== "proposed") return [];
      const record = experimentFor(f, [...byFix.values()]);
      return record === undefined ? [] : [record];
    }),
  });
  writeAtomic(path, `${JSON.stringify(experiments, null, 2)}\n`);
  return { experiments, records, path, costUsd };
}

/** A hash of what a fix changes: the same for the same fix, written again or not. */
export function fixHash(fix: ProposedFix): string {
  return sha256Hex(canonicalJson(fix.change)).slice(0, 16);
}

/**
 * The experiment on this fix, if there is one. A fix written again keeps its
 * id, so an experiment on the earlier version doesn't count. Records from
 * before `fixHash` existed are taken at their word.
 */
export function experimentFor(
  fix: ProposedFix,
  experiments: readonly ExperimentRecord[] | undefined,
): ExperimentRecord | undefined {
  const hash = fixHash(fix);
  return experiments?.find(
    (e) => e.fixId === fix.id && (e.fixHash === undefined || e.fixHash === hash),
  );
}

/** The proposed fixes to verify: those named, or the first `limit`. */
export function selectFixes(
  fixes: CheckFixes,
  fixIds?: readonly string[],
  limit?: number,
): ProposedFix[] {
  const proposed = fixes.fixes.filter((f): f is ProposedFix => f.status === "proposed");
  if (fixIds !== undefined) {
    return fixIds.map((id) => {
      const fix = proposed.find((f) => f.id === id);
      if (fix === undefined) {
        throw new ShakedownError(
          "INVALID_ARGUMENT",
          `no proposed fix ${id} in check ${fixes.checkId}`,
          {
            hint: `Its proposed fixes: ${proposed.map((f) => f.id).join(", ") || "none"}.`,
          },
        );
      }
      return fix;
    });
  }
  return limit === undefined ? proposed : proposed.slice(0, limit);
}

/** What an experiment's arms are, and how to tell that a run met its arm's version. */
export type ExperimentPlan =
  | {
      kind: "arms";
      /** Baseline first. Their experiment id is set when the experiment starts. */
      arms: [RunArm, RunArm];
      reached: (http: readonly HttpExchange[], arm: "baseline" | "fix") => boolean;
    }
  | { kind: "not_verifiable" | "skipped"; reason: string };

/** How a fix becomes two arms, or why it can't be run. */
export function planExperiment(fix: ProposedFix, pageMap: PageMap | undefined): ExperimentPlan {
  const tag = (arm: "baseline" | "fix") => ({ id: "pending", fixId: fix.id, arm });
  const change = fix.change;
  if (change.kind === "error_message") {
    return {
      kind: "not_verifiable",
      reason: "the fix is in the product's error message, which re-running agents can't change",
    };
  }
  if (change.kind === "agents_file") {
    const marker = agentsMarker(change.content);
    return {
      kind: "arms",
      arms: [
        { experiment: tag("baseline") },
        { experiment: tag("fix"), files: [{ name: change.path, content: change.content }] },
      ],
      // The baseline has no AGENTS.md: nothing to meet.
      reached: (http, arm) =>
        arm === "fix" &&
        http.some((r) => r.category === "llm" && (r.request.body?.text.includes(marker) ?? false)),
    };
  }
  const page = pageMap?.pages.find((p) => p.url === change.pageUrl);
  if (page === undefined) {
    return { kind: "skipped", reason: `${change.pageUrl} isn't in the check's page map` };
  }
  if (page.hash !== change.pageHash) {
    return {
      kind: "skipped",
      reason: `${change.pageUrl} isn't the page the fix was written for: write the fix again`,
    };
  }
  const patched = applyEdits(page.markdown, change.edits);
  if (patched.text === undefined) {
    return {
      kind: "skipped",
      reason: `the edits no longer apply: ${patched.problems.join("; ")}`,
    };
  }
  const served = (body: string) => [{ url: page.url, body, contentType: SERVED_CONTENT_TYPE }];
  return {
    kind: "arms",
    arms: [
      { experiment: tag("baseline"), serve: served(page.markdown) },
      { experiment: tag("fix"), serve: served(patched.text) },
    ],
    reached: (http, arm) => http.some((r) => r.served?.label === arm),
  };
}

/**
 * A line of the AGENTS.md as it appears in a model request's JSON body: the
 * longest line, cut to 80 characters and JSON-escaped. Finding it there shows
 * the agent's model was given the file.
 */
export function agentsMarker(content: string): string {
  const longest = content
    .split("\n")
    .map((line) => line.trim())
    .reduce((a, b) => (b.length > a.length ? b : a), "");
  return JSON.stringify(longest.slice(0, 80)).slice(1, -1);
}

function findingTasks(
  analysis: CheckAnalysis,
  fix: ProposedFix,
  checkDir: string,
): Task[] | string {
  const finding = analysis.findings.find((f) => f.id === fix.findingId);
  if (finding === undefined) return `the analysis no longer has finding ${fix.findingId}`;
  const tasks = finding.tasks.flatMap((t) => {
    try {
      return [loadTask(join(checkDir, "tasks", t.taskId))];
    } catch (error) {
      if (error instanceof ShakedownError && error.category !== "internal") return [];
      throw error;
    }
  });
  return tasks.length > 0 ? tasks : "none of the finding's tasks can be loaded";
}

function measured(input: {
  experimentId: string;
  fixId: string;
  findingId: string;
  kind: ProposedFix["change"]["kind"];
  fixHash: string;
  check: CheckSession;
  repeats: number;
  tasks: readonly Task[];
  result: RunAllResult;
  measure: "pass" | "pass_without_workaround" | "pass_without_recovered_error";
  /** For a run that passed its checks: does it count as a success under `measure`? */
  succeeded: (runId: string, docsUrl: string) => boolean;
  reached: (runId: string, arm: "baseline" | "fix") => boolean;
  startedAt: Date;
  endedAt: Date;
}): ExperimentRecord {
  const empty = (): ArmTally => ({ passed: 0, counted: 0, errors: 0, reached: 0, runIds: [] });
  const total = { baseline: empty(), fix: empty() };
  const perTask = new Map(
    input.tasks.map((t) => [t.manifest.id, { baseline: empty(), fix: empty() }]),
  );
  for (const run of input.result.runs) {
    const arm = run.run.arm?.experiment.arm;
    const tallies = perTask.get(run.run.task.manifest.id);
    if (arm === undefined || tallies === undefined) continue;
    const success =
      run.verdict.status === "pass" &&
      input.succeeded(run.runId, run.run.task.manifest.target.docsUrl);
    for (const tally of [tallies[arm], total[arm]]) {
      tally.runIds.push(run.runId);
      if (run.verdict.status === "error") {
        tally.errors += 1;
        continue;
      }
      tally.counted += 1;
      if (run.verdict.status === "pass" && success) tally.passed += 1;
    }
    if (run.verdict.status !== "error" && input.reached(run.runId, arm)) {
      tallies[arm].reached += 1;
      total[arm].reached += 1;
    }
  }
  const lift = liftBetween(total.baseline, total.fix);
  const outcome = outcomeOf(lift);
  return {
    status: "measured",
    experimentId: input.experimentId,
    fixId: input.fixId,
    findingId: input.findingId,
    kind: input.kind,
    fixHash: input.fixHash,
    models: [...input.check.models],
    repeats: input.repeats,
    sameTasks: true,
    measure: input.measure,
    tasks: [...perTask].map(([taskId, t]) => ({ taskId, ...t })),
    ...total,
    lift,
    outcome,
    reliable: outcome !== "inconclusive",
    costUsd: input.result.totalCostUsd,
    startedAt: input.startedAt.toISOString(),
    endedAt: input.endedAt.toISOString(),
    ...(input.result.stopReason === undefined ? {} : { stopReason: input.result.stopReason }),
  };
}

function readTrajectory(store: RunStore, runId: string): TrajectoryStep[] {
  try {
    return store.readTrajectory(runId);
  } catch {
    return [];
  }
}

function readHttp(store: RunStore, runId: string): HttpExchange[] {
  try {
    return store.readHttp(runId);
  } catch {
    return [];
  }
}

/** `20261204-223000`: when the experiment started, for its id. */
function stampOf(date: Date): string {
  return date.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
}

function readJson(path: string): unknown {
  return readJsonFile(path);
}

function readPageMap(path: string): PageMap | undefined {
  if (!existsSync(path)) return undefined;
  return parseOrThrow(PageMapSchema, readJson(path), { code: "RUN_UNREADABLE", source: path });
}

/** The check's `experiments.json`, if it has one. */
export function readExperiments(checkDir: string): CheckExperiments | undefined {
  const path = join(checkDir, EXPERIMENTS_FILE);
  if (!existsSync(path)) return undefined;
  return parseOrThrow(CheckExperimentsSchema, readJson(path), {
    code: "RUN_UNREADABLE",
    source: path,
  });
}

/** `METHOD endpoint` of every error a finding's passing runs recovered from (ADR 0079). */
function recoveredKeys(summaries: readonly RunSummary[], runIds: readonly string[]): Set<string> {
  const wanted = new Set(runIds);
  const keys = new Set<string>();
  for (const s of summaries) {
    if (!wanted.has(s.runId) || s.status !== "pass" || s.workedAround !== undefined) continue;
    for (const r of s.recoveredErrors ?? []) keys.add(`${r.method} ${r.endpoint}`);
  }
  return keys;
}

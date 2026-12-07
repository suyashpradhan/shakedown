import { dirname } from "node:path";
import { dockerVersion } from "@shakedownhq/runner";
import {
  type CheckSession,
  type ExperimentRecord,
  type Finding,
  type FixRecord,
  type RunClassification,
  ShakedownError,
  type ShakedownScore,
  type VerdictStatus,
} from "@shakedownhq/schemas";
import { throwIfAborted } from "./abort.js";
import {
  type CheckSessionEvent,
  type CheckSessionResult,
  DEFAULT_AGENT_MODEL,
  DEFAULT_CHECK_BUDGET_USD,
  DEFAULT_CHECK_REPEATS,
  type RunCheckSessionOptions,
  runCheckSession,
} from "./check-session/session.js";
import { loadConfigOrDefaults } from "./config.js";
import { DEFAULT_MAX_PAGES, MAX_MAX_PAGES } from "./docs/reader.js";
import { DEFAULT_TASK_COUNT, MAX_TASK_COUNT } from "./generate/generator.js";
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY, type RunEvent } from "./orchestrator.js";
import { MODEL_PROVIDERS, readEnvFile, resolveSecrets } from "./secrets.js";

// The programmatic API (spec Part F, ADR 0063): createShakedown().check()
// does what `shakedown check <url>` does, with typed events and an
// AbortSignal. Its options, events and report are the public contract,
// versioned by semver; everything they're built from may change.

/** At most this many models in one check, as on the command line. */
export const MAX_CHECK_MODELS = 5;
/** Runs per task and model, at most. */
export const MAX_CHECK_REPEATS = 20;

export interface ShakedownOptions {
  /** The config file. Default: `shakedown.config.ts` (or .mts/.js/.mjs) in `cwd`, if there is one. */
  configPath?: string;
  /** Where to look for the config and `.env` when `configPath` isn't given. Default: `process.cwd()`. */
  cwd?: string;
  /** Where keys are read from, before `.env`. Default: `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
}

export interface CheckOptions {
  target: {
    /** The docs site's root, e.g. `https://resend.com/docs`. */
    docsUrl: string;
  };
  tasks?: {
    /** Tasks to write from the docs, 1 to 20. Default 6. */
    generate?: number;
  };
  /**
   * OpenRouter model ids for the agents, e.g. `"anthropic/claude-haiku-5.5"`.
   * Default: the config's models, or Haiku without a config.
   */
  models?: readonly string[];
  /** Runs per task and model, 1 to 20. Default: the config's repeats, or 3 without a config. */
  repeats?: number;
  /** Spend limit for the whole check, in US dollars. Default 5. */
  budgetUsd?: number;
  /** Have a judge read passing runs (ADR 0032). Default: on if the config has a `judge` section. */
  judge?: boolean;
  /** Classify the failures and group them into findings. Default true. */
  analyze?: boolean;
  /** Write fixes for the top findings. Needs `analyze`. Default true. */
  fix?: boolean;
  /** Measure each fix's lift by re-running its tasks. Needs `fix`. Default true. */
  verifyFixes?: boolean;
  /** Docs pages read at most, 1 to 1000. Default 50. */
  maxPages?: number;
  /** Sandbox runs at the same time, 1 to 8. Default 2. */
  concurrency?: number;
  /** Called as the check goes. A listener that throws stops the check. */
  onEvent?: (event: ShakedownEvent) => void;
  /**
   * Stops the check wherever it is: model calls are cancelled, agent runs are
   * stopped and their containers removed, and `check()` rejects with a
   * ShakedownError whose code is `ABORTED`. Finished runs stay saved.
   */
  signal?: AbortSignal;
}

/** The steps of a check, in order. A step that's turned off or has nothing to do is skipped. */
export type CheckPhase =
  | "reading-docs"
  | "writing-tasks"
  | "running-agents"
  | "analyzing"
  | "fixing"
  | "verifying";

/** Why a run ran: on the check's tasks, or in an experiment measuring a fix. */
export type RunPurpose = "check" | "experiment";

export type ShakedownEvent =
  /** A step started. `budgetUsd` is its share of the spend limit, where it has one. */
  | { type: "phase"; phase: CheckPhase; budgetUsd?: number }
  /** The docs were read. */
  | { type: "docs-read"; pages: number; truncated: boolean }
  /** A written task's reference solution was run in the sandbox. A task that failed may be repaired and proved again. */
  | { type: "task-proved"; taskId: string; passed: boolean }
  | {
      type: "run-started";
      runId: string;
      taskId: string;
      model: string;
      purpose: RunPurpose;
      /** For an experiment's runs: the fix, and which side of the comparison. */
      experiment?: { fixId: string; arm: "baseline" | "fix" };
    }
  | {
      type: "run-finished";
      runId: string;
      taskId: string;
      model: string;
      purpose: RunPurpose;
      experiment?: { fixId: string; arm: "baseline" | "fix" };
      status: VerdictStatus;
      costUsd: number;
    }
  /** A failed run was classified: what went wrong and where. */
  | { type: "run-classified"; classification: RunClassification }
  /** A fix was written for a finding, or skipped with a reason. */
  | { type: "fix-written"; record: FixRecord }
  /** A fix's lift was measured. */
  | { type: "experiment-measured"; record: ExperimentRecord }
  /** Something worth knowing that doesn't stop the check, e.g. the budget ran out before every run. */
  | { type: "warning"; message: string };

export interface ShakedownReport {
  checkId: string;
  /** Where everything was saved: `<outDir>/checks/<checkId>/`. */
  dir: string;
  /** 0 to 100, or null when nothing was analysed or no run counted (ADR 0047). */
  shakedownScore: number | null;
  /** How the score was made up, per task and per model. */
  score: ShakedownScore | null;
  /** Passed runs over runs without an infrastructure error, or null when none ran. */
  passRate: number | null;
  /** Everything the check cost, in US dollars. */
  costUsd: number;
  /** Most runs first. Empty when analysis was off or nothing failed. */
  findings: Finding[];
  fixes: FixRecord[];
  experiments: ExperimentRecord[];
  /** The saved `check.json`. */
  check: CheckSession;
}

export interface Shakedown {
  /**
   * Writes tasks from a docs site, runs agents on them, finds why they failed,
   * proposes fixes and measures them: what `shakedown check <url>` does.
   *
   * @throws ShakedownError `INVALID_ARGUMENT` for bad options, `MISSING_SECRET`
   *   without an OpenRouter key, `DOCKER_UNAVAILABLE`, `DOCS_UNREADABLE`,
   *   `LLM_FAILED`, `BUDGET_EXCEEDED`, `ABORTED`, and the config's errors
   */
  check(options: CheckOptions): Promise<ShakedownReport>;
}

/** What createShakedown calls; tests pass stand-ins. */
export interface ShakedownInternals {
  runCheckSession: (options: RunCheckSessionOptions) => Promise<CheckSessionResult>;
  dockerVersion: () => Promise<unknown>;
}

/** Programmatic access to Shakedown. Nothing is read until a method is called. */
export function createShakedown(options: ShakedownOptions = {}): Shakedown {
  return createShakedownWith(options, { runCheckSession, dockerVersion });
}

/** @internal createShakedown with its dependencies passed in. Not part of the public API. */
export function createShakedownWith(
  options: ShakedownOptions,
  internals: ShakedownInternals,
): Shakedown {
  return {
    async check(checkOptions) {
      const settings = validate(checkOptions);
      const { signal } = checkOptions;
      throwIfAborted(signal);
      const loaded = await loadConfigOrDefaults({
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const secrets = resolveSecrets(
        loaded.config,
        options.env ?? process.env,
        readEnvFile(dirname(loaded.path)),
      );
      const keyName = MODEL_PROVIDERS.openrouter.keyEnv;
      const modelKey = secrets.find((s) => s.secret.name === keyName);
      if (modelKey === undefined) {
        throw new ShakedownError("MISSING_SECRET", `not set: ${keyName}`, {
          hint: "A check calls models through OpenRouter. Set the key in the environment or in .env.",
        });
      }
      // Before any model call is paid for.
      await internals.dockerVersion();
      throwIfAborted(signal);

      const emit = mapEvents(checkOptions.onEvent);
      emit.phase("reading-docs");
      const result = await internals.runCheckSession({
        startUrl: checkOptions.target.docsUrl,
        loaded,
        modelKey: modelKey.secret,
        secrets,
        budgetUsd: settings.budgetUsd,
        models:
          settings.models === undefined
            ? loaded.config.models
            : settings.models.map((id) => ({ provider: "openrouter" as const, id })),
        repeats:
          settings.repeats ?? (loaded.fromFile ? loaded.config.repeats : DEFAULT_CHECK_REPEATS),
        judge: checkOptions.judge ?? loaded.config.judge !== undefined,
        analyze: checkOptions.analyze !== false,
        fix: checkOptions.fix !== false,
        verify: checkOptions.verifyFixes !== false,
        count: settings.count,
        maxPages: settings.maxPages,
        concurrency: settings.concurrency,
        onEvent: emit.event,
        ...(signal === undefined ? {} : { signal }),
      });
      return report(result);
    },
  };
}

interface Settings {
  count: number;
  maxPages: number;
  concurrency: number;
  budgetUsd: number;
  repeats: number | undefined;
  models: readonly string[] | undefined;
}

/** @throws ShakedownError `INVALID_ARGUMENT`, naming the option */
function validate(options: CheckOptions): Settings {
  const url = options.target?.docsUrl;
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) {
    throw invalid(`target.docsUrl must be an http(s) URL, not ${JSON.stringify(url)}`);
  }
  const models = options.models;
  if (models !== undefined) {
    const ids = [...models];
    if (
      ids.length === 0 ||
      ids.length > MAX_CHECK_MODELS ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || id.trim() === "" || id.trim() !== id)
    ) {
      throw invalid(
        `models must list 1 to ${MAX_CHECK_MODELS} different OpenRouter model ids, e.g. "anthropic/claude-haiku-5.5"`,
      );
    }
  }
  const budgetUsd = options.budgetUsd ?? DEFAULT_CHECK_BUDGET_USD;
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
    throw invalid(`budgetUsd must be a positive number of US dollars, not ${budgetUsd}`);
  }
  return {
    count: int("tasks.generate", options.tasks?.generate, DEFAULT_TASK_COUNT, MAX_TASK_COUNT),
    maxPages: int("maxPages", options.maxPages, DEFAULT_MAX_PAGES, MAX_MAX_PAGES),
    concurrency: int("concurrency", options.concurrency, DEFAULT_CONCURRENCY, MAX_CONCURRENCY),
    budgetUsd,
    repeats:
      options.repeats === undefined
        ? undefined
        : int("repeats", options.repeats, DEFAULT_CHECK_REPEATS, MAX_CHECK_REPEATS),
    models,
  };
}

function int(name: string, value: number | undefined, fallback: number, max: number): number {
  const n = value ?? fallback;
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw invalid(`${name} must be a whole number from 1 to ${max}, not ${value}`);
  }
  return n;
}

function invalid(message: string): ShakedownError {
  return new ShakedownError("INVALID_ARGUMENT", message, {
    hint: "Each option's range is in the API docs: docs/api.md, under check(options).",
  });
}

/** Turns the check's internal events into public ones. */
function mapEvents(listener: ((event: ShakedownEvent) => void) | undefined): {
  phase: (phase: CheckPhase) => void;
  event: (event: CheckSessionEvent) => void;
} {
  const send = listener ?? (() => {});
  const run = (event: RunEvent, purpose: RunPurpose): void => {
    if (event.type === "started" || event.type === "finished") {
      const { run: planned } = event;
      const base = {
        runId: event.runId,
        taskId: planned.task.manifest.id,
        model: planned.model.id,
        purpose,
        ...(planned.arm === undefined
          ? {}
          : {
              experiment: { fixId: planned.arm.experiment.fixId, arm: planned.arm.experiment.arm },
            }),
      };
      send(
        event.type === "started"
          ? { type: "run-started", ...base }
          : {
              type: "run-finished",
              ...base,
              status: event.verdict.status,
              costUsd: event.costUsd,
            },
      );
    } else if (event.type === "stopping") {
      send({ type: "warning", message: `No more runs start: ${event.reason}` });
    } else if (event.type === "warning") {
      send({ type: "warning", message: event.message });
    }
  };
  return {
    phase: (phase) => send({ type: "phase", phase }),
    event: (event) => {
      switch (event.type) {
        case "generation": {
          const inner = event.event;
          if (inner.type === "docs") {
            send({
              type: "docs-read",
              pages: inner.pageMap.pages.length,
              truncated: inner.pageMap.truncated,
            });
            send({ type: "phase", phase: "writing-tasks" });
          } else if (inner.type === "proved") {
            send({ type: "task-proved", taskId: inner.taskId, passed: inner.passed });
          }
          // Proving runs are the reference solutions, not agents: task-proved covers them.
          return;
        }
        case "running":
          send({ type: "phase", phase: "running-agents", budgetUsd: event.agentsUsd });
          return;
        case "run":
          run(event.event, "check");
          return;
        case "analyzing":
          send({ type: "phase", phase: "analyzing", budgetUsd: event.analysisUsd });
          return;
        case "analysis":
          if (event.event.type === "classified") {
            send({ type: "run-classified", classification: event.event.classification });
          }
          return;
        case "fixing":
          send({ type: "phase", phase: "fixing", budgetUsd: event.fixUsd });
          return;
        case "fix":
          if (event.event.type === "fixed")
            send({ type: "fix-written", record: event.event.record });
          return;
        case "verifying":
          send({ type: "phase", phase: "verifying", budgetUsd: event.verifyUsd });
          return;
        case "verify":
          if (event.event.type === "run") run(event.event.event, "experiment");
          else if (event.event.type === "verified") {
            send({ type: "experiment-measured", record: event.event.record });
          }
          return;
      }
    },
  };
}

function report(result: CheckSessionResult): ShakedownReport {
  const analysis = result.analysis?.analysis;
  const score = analysis?.score ?? null;
  return {
    checkId: result.check.checkId,
    dir: result.dir,
    shakedownScore: score === null ? null : score.value,
    score,
    passRate: result.check.passRate,
    costUsd: result.check.costUsd.total,
    findings: analysis?.findings ?? [],
    fixes: result.fixes?.records ?? [],
    experiments: result.experiments?.records ?? [],
    check: result.check,
  };
}

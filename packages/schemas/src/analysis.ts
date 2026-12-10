import { z } from "zod";
import type { CheckSpec } from "./check.js";
import { PathSafeIdSchema, SchemaVersionField, SlugSchema, TimestampSchema } from "./common.js";
import { ExitReasonSchema } from "./run.js";

/**
 * Why a run failed (ADR 0038). The spec's eight categories plus `task_defect`:
 * a failure caused by the task itself, such as a check stricter than the
 * prompt. It is reported apart and never counted against the docs.
 */
export const FindingCategorySchema = z.enum([
  "docs_gap",
  "stale_example",
  "misleading_error",
  "sdk_bug",
  "missing_capability",
  "agent_limitation",
  "environment",
  "task_defect",
  "unknown",
  /**
   * A passing run whose agent read the library's code, said the docs differ,
   * and followed the code (ADR 0078). Found by rule, never by the classifier.
   */
  "docs_contradict_code",
]);
export type FindingCategory = z.infer<typeof FindingCategorySchema>;

export const ClassificationConfidenceSchema = z.enum(["high", "medium", "low"]);
export type ClassificationConfidence = z.infer<typeof ClassificationConfidenceSchema>;

/** One failed run's root cause, decided by a rule or by the classifier model. */
export const RunClassificationSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("classified"),
    runId: PathSafeIdSchema,
    taskId: SlugSchema,
    category: FindingCategorySchema,
    confidence: ClassificationConfidenceSchema,
    /** `rule`: code decided, with `rule` naming which. `model`: the classifier did, with `model`. */
    source: z.enum(["rule", "model"]),
    rule: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    /** The root cause in one sentence. */
    rootCause: z.string().min(1),
    /** Why, in a few sentences a reviewer can check against the evidence. */
    explanation: z.string(),
    /** Labels shown to the classifier that exist: `S12` (a step), `P2` (a docs page). */
    evidence: z.array(z.string()),
    /** The docs page the cause lies in, when there is one: where a fix would go. */
    docsPage: z.string().optional(),
    /** The run summary's failure step (ADR 0037). */
    failureStep: z.int().nonnegative().optional(),
    /** Labels the classifier cited that weren't shown to it. */
    unknownCitations: z.array(z.string()),
    costUsd: z.number().nonnegative(),
    cached: z.boolean(),
  }),
  /** Not classified: the model call failed or the budget ran out. */
  z.object({
    status: z.literal("skipped"),
    runId: PathSafeIdSchema,
    taskId: SlugSchema,
    model: z.string().min(1),
    reason: z.string(),
  }),
]);
export type RunClassification = z.infer<typeof RunClassificationSchema>;

/**
 * Where a finding's fix goes (ADR 0039). One finding, one target: the fixer
 * writes one fix for it and an experiment re-runs its tasks.
 * - `docs_page`: the docs page the classifier named.
 * - `unlocated`: a docs-side cause with no page named; the fixer has to find where.
 * - `task`: the task itself (`task_defect`): fix or drop the task, not the docs.
 * - `setup`: Shakedown's own sandbox or network (`environment`), by the rule that found it.
 */
export const FixTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("docs_page"), url: z.string().min(1) }),
  z.object({ kind: z.literal("unlocated"), taskId: SlugSchema }),
  z.object({ kind: z.literal("task"), taskId: SlugSchema }),
  z.object({ kind: z.literal("setup"), rule: z.string().min(1) }),
]);
export type FixTarget = z.infer<typeof FixTargetSchema>;

/** One failed run in a finding: enough to link into the run at its failure step. */
export const FindingRunSchema = z.object({
  runId: PathSafeIdSchema,
  taskId: SlugSchema,
  confidence: ClassificationConfidenceSchema,
  source: z.enum(["rule", "model"]),
  rule: z.string().min(1).optional(),
  rootCause: z.string().min(1),
  failureStep: z.int().nonnegative().optional(),
  evidence: z.array(z.string()),
});
export type FindingRun = z.infer<typeof FindingRunSchema>;

/** Failed runs that share a category and a fix target (ADR 0039). */
export const FindingSchema = z.object({
  /** Stable for the same category and target: `docs-gap-3f2a1c9e`. */
  id: SlugSchema,
  category: FindingCategorySchema,
  target: FixTargetSchema,
  /** The most common root cause among its runs. */
  title: z.string().min(1),
  /** Each distinct root cause, most common first, with the runs that gave it. */
  rootCauses: z
    .array(z.object({ text: z.string().min(1), runIds: z.array(PathSafeIdSchema).min(1) }))
    .min(1),
  runs: z.array(FindingRunSchema).min(1),
  /** Tasks it affects. `totalRuns` is every run of the task, when known. */
  tasks: z
    .array(
      z.object({
        taskId: SlugSchema,
        failedRuns: z.int().positive(),
        totalRuns: z.int().positive().optional(),
      }),
    )
    .min(1),
  /** How many of its runs were classified with each confidence. */
  confidence: z.object({
    high: z.int().nonnegative(),
    medium: z.int().nonnegative(),
    low: z.int().nonnegative(),
  }),
  /** What classifying its runs cost. */
  costUsd: z.number().nonnegative(),
});
export type Finding = z.infer<typeof FindingSchema>;

// --- Run summaries (ADR 0037), saved by `shakedown analyze` (ADR 0040) -----------------

export const CheckTypeSchema = z.enum([
  "fileExists",
  "fileContains",
  "commandSucceeds",
  "commandOutputMatches",
  "httpRequestMade",
  "noHttpErrorsFrom",
]);
// Fails to compile if the list and the check types drift apart.
type _SameCheckTypes = [z.infer<typeof CheckTypeSchema>] extends [CheckSpec["type"]]
  ? [CheckSpec["type"]] extends [z.infer<typeof CheckTypeSchema>]
    ? true
    : never
  : never;
const _checkTypesMatch: _SameCheckTypes = true;
void _checkTypesMatch;

/** Outcome checks look at the result; process checks look at how it was reached. */
export const CheckKindSchema = z.enum(["outcome", "process"]);
export type CheckKind = z.infer<typeof CheckKindSchema>;

export const FailedCheckSchema = z.object({
  checkId: z.string().min(1),
  type: CheckTypeSchema,
  kind: CheckKindSchema,
  status: z.enum(["fail", "error"]),
  evidence: z.string(),
});
export type FailedCheck = z.infer<typeof FailedCheckSchema>;

export const EventKindSchema = z.enum([
  "docs_read",
  "request_failed",
  "request_blocked",
  "command_failed",
  "tool_error",
  "file_edit",
  "agent_error",
  "first_hit",
  "finished",
]);
export type EventKind = z.infer<typeof EventKindSchema>;

export const SummaryEventSchema = z.object({
  /** The trajectory step it happened at (`S<step>`). */
  step: z.int().nonnegative(),
  kind: EventKindSchema,
  text: z.string(),
});
export type SummaryEvent = z.infer<typeof SummaryEventSchema>;

/**
 * How the failure step was chosen, most specific first:
 * - `agent_error`: the agent reported an error.
 * - `ran_out`: time or steps ran out; the first trouble after the last edit.
 * - `wrong_request`: an HTTP check failed and the agent did call that host;
 *   its last request there, the closest it came.
 * - `missing_request`: an HTTP check failed and the agent never called that host.
 * - `bad_output`: an outcome check failed; the agent's last failed run of
 *   its program, else its last edit of the file the check looks at.
 * - `process_only`: only `noHttpErrorsFrom` failed; its first failed request.
 * - `unlocated`: no rule applied (e.g. only the judge objected); the last step.
 */
export const FailureRuleSchema = z.enum([
  "agent_error",
  "ran_out",
  "wrong_request",
  "missing_request",
  "bad_output",
  "process_only",
  "unlocated",
]);
export type FailureRule = z.infer<typeof FailureRuleSchema>;

export const FailureStepSchema = z.object({
  step: z.int().nonnegative(),
  rule: FailureRuleSchema,
  why: z.string(),
  /** The first failed request, failed command or tool error, if there was one. */
  firstTrouble: z.int().nonnegative().optional(),
  /** `[S<n>] …` for the steps around `step`. */
  context: z.array(z.string()),
});
export type FailureStep = z.infer<typeof FailureStepSchema>;

const Count = z.int().nonnegative();

export const RunSummarySchema = z.object({
  runId: PathSafeIdSchema,
  taskId: SlugSchema,
  /** `provider/id`. */
  model: z.string().min(1),
  repeatIndex: Count,
  status: z.enum(["pass", "fail", "incomplete", "error"]),
  exitReason: ExitReasonSchema.optional(),
  durationMs: Count.optional(),
  costUsd: z.number().nonnegative(),
  counts: z.object({
    steps: Count,
    toolCalls: Count,
    shellCommands: Count,
    failedCommands: Count,
    toolErrors: Count,
    fileEdits: Count,
  }),
  checks: z.object({
    total: Count,
    failed: z.array(FailedCheckSchema),
    /** Checks failed, and every one of them was a process check. */
    onlyProcessFailed: z.boolean(),
  }),
  /** The product's traffic: everything but the agent's own model calls. */
  http: z.object({
    requests: Count,
    failed: Count,
    blocked: Count,
    /**
     * Failed or blocked requests before the first one an `httpRequestMade`
     * check accepts: how much guessing it took to find the right call. Null
     * when the task has no such check or no request satisfied one.
     */
    failedBeforeFirstHit: Count.nullable(),
    /**
     * How many of those the sandbox blocked: guesses at other hosts (a search
     * engine, the product's website) rather than wrong requests the product
     * answered (ADR 0047). Null when `failedBeforeFirstHit` is; absent from
     * summaries saved before it existed.
     */
    blockedBeforeFirstHit: Count.nullable().optional(),
    /**
     * Refused GETs to well-known discovery paths (`/openapi.json`,
     * `/api-docs`, a bare `/api/v1`) that agents try before reading the docs
     * (ADR 0079). Not in `failed` or `failedBeforeFirstHit`, so they don't
     * lower the score. Absent from summaries saved before it existed.
     */
    specProbes: Count.optional(),
  }),
  docs: z.object({ pagesRead: Count, llmsTxt: z.boolean(), openApi: z.boolean() }),
  events: z.array(SummaryEventSchema),
  /** Events left out of the middle to stay within the cap. */
  omittedEvents: Count,
  /** For `fail` and `incomplete` runs. */
  failure: FailureStepSchema.optional(),
  /**
   * For `pass` runs that worked around wrong docs (ADR 0078): the agent's
   * words, the package source it read, and the docs page it most likely means.
   */
  /**
   * For `pass` runs (ADR 0079): errors the API answered (400, 422, 428…)
   * before a later request to the same endpoint succeeded. The agent learned
   * from the error what the docs didn't say. Absent when none.
   */
  recoveredErrors: z
    .array(
      z.object({
        method: z.string().min(1),
        /** The path with ids as `{id}`. */
        endpoint: z.string().min(1),
        status: z.int().min(400).max(499),
        code: z.string().min(1).optional(),
        message: z.string(),
        /** The step that made the request, when it was placed. */
        step: Count.optional(),
        /** The docs page's full URL that most likely covers the endpoint. */
        page: z.string().min(1).optional(),
      }),
    )
    .optional(),
  workedAround: z
    .object({
      quote: z.string().min(1),
      sourceFile: z.string().min(1),
      /** The page's full URL. */
      page: z.string().min(1).optional(),
      step: Count,
      /** The start of what the source read printed: what the code really says. */
      sourceExcerpt: z.string().optional(),
    })
    .optional(),
});
export type RunSummary = z.infer<typeof RunSummarySchema>;

// --- A check's analysis (ADR 0040) ---------------------------------------------------

/** `checks/<checkId>/analysis.json`: what `shakedown analyze` found in a check's runs. */
// --- The Shakedown Score (ADR 0047) ------------------------------------------------

const ScoreValue = z.int().min(0).max(100);

/**
 * The average, across tasks, of how often agents passed, with a pass that
 * needed wrong requests to the product first counting three quarters.
 */
export const ShakedownScoreSchema = z.strictObject({
  value: ScoreValue,
  /** Runs the score counts. */
  counted: z.int().positive(),
  passed: z.int().nonnegative(),
  /** Passes that made a wrong request to the product before succeeding. */
  guessed: z.int().nonnegative(),
  /**
   * Passes that worked around wrong docs (ADR 0078), counted half. Absent from
   * scores saved before it existed.
   */
  workedAround: z.int().nonnegative().optional(),
  /** Runs left out: infrastructure errors, and failures blamed on the task or the sandbox. */
  leftOut: z.strictObject({
    errors: z.int().nonnegative(),
    taskDefect: z.int().nonnegative(),
    environment: z.int().nonnegative(),
  }),
  /** Failed runs counted because nothing classified them (no classifier, or it was skipped). */
  unclassified: z.int().nonnegative(),
  tasks: z.array(
    z.strictObject({ taskId: SlugSchema, value: ScoreValue, counted: z.int().positive() }),
  ),
  /** The same score from each model's runs alone. */
  models: z.array(
    z.strictObject({ model: z.string().min(1), value: ScoreValue, counted: z.int().positive() }),
  ),
});
export type ShakedownScore = z.infer<typeof ShakedownScoreSchema>;

export const CheckAnalysisSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  checkId: PathSafeIdSchema,
  analyzedAt: TimestampSchema,
  /** The classifier model, or null when no model key was set and only the rules ran. */
  classifierModel: z.string().min(1).nullable(),
  /** Whether the check's docs page map was found, so the classifier could read the docs. */
  docsShown: z.boolean(),
  /** Model spend for this analysis, in US dollars. Rules and cached answers cost nothing. */
  costUsd: z.number().nonnegative(),
  /** Every readable run of the check, in the check's order. */
  summaries: z.array(RunSummarySchema),
  /** One per failed or incomplete run. */
  classifications: z.array(RunClassificationSchema),
  /** Ranked: most runs first (ADR 0039). */
  findings: z.array(FindingSchema),
  /** Runs whose files or task couldn't be read, and why. */
  unreadable: z.array(z.strictObject({ runId: PathSafeIdSchema, reason: z.string() })),
  /** Null when no run could be counted. Absent from analyses saved before ADR 0047. */
  score: ShakedownScoreSchema.nullable().optional(),
});
export type CheckAnalysis = z.infer<typeof CheckAnalysisSchema>;

import { z } from "zod";
import { PathSafeIdSchema, SlugSchema } from "./common.js";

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

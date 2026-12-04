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

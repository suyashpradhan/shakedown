import { z } from "zod";
import { CheckResultSchema } from "./check.js";
import {
  PathSafeIdSchema,
  SchemaVersionField,
  Sha256Schema,
  SlugSchema,
  TimestampSchema,
} from "./common.js";
import { ModelPriceSchema } from "./config.js";
import { JudgeResultSchema } from "./judge.js";

/** Why the agent stopped. */
export const ExitReasonSchema = z.enum([
  "completed", // the agent finished on its own
  "timeout", // hit the task's timeoutSec
  "max_steps", // hit the task's maxSteps
  "aborted", // the user cancelled (Ctrl+C) or a budget was reached
  "infra_error", // our sandbox, proxy or Docker failed: not the agent's fault
]);
export type ExitReason = z.infer<typeof ExitReasonSchema>;

/**
 * `meta.json`: everything needed to reproduce a run. A run is one execution of
 * task × agent × model × repeat index.
 */
export const RunMetaSchema = z.object({
  schemaVersion: SchemaVersionField,
  runId: PathSafeIdSchema,
  taskId: SlugSchema,
  taskVersion: z.int().min(1),
  /** Hash of the task folder's contents (manifest, prompt, checks, fixtures). */
  taskHash: Sha256Schema,
  agent: z.object({ name: SlugSchema, version: z.string().min(1) }),
  model: z.object({
    provider: z.string().min(1),
    id: z.string().min(1),
    /** The price the run's cost was worked out from; absent when the provider reported it (ADR 0070). */
    price: ModelPriceSchema.optional(),
  }),
  repeatIndex: z.int().nonnegative(),
  /** Hash of the resolved config, with secrets excluded. */
  configHash: Sha256Schema,
  shakedownVersion: z.string().min(1),
  startedAt: TimestampSchema,
  /** Absent while the run is in progress or if Shakedown crashed mid-run. */
  endedAt: TimestampSchema.optional(),
  exitReason: ExitReasonSchema.optional(),
  /** Set when the run is one side of an experiment on a fix (ADR 0042). */
  experiment: z
    .object({
      id: PathSafeIdSchema,
      fixId: z.string().min(1),
      arm: z.enum(["baseline", "fix"]),
    })
    .optional(),
});
export type RunMeta = z.infer<typeof RunMetaSchema>;

/**
 * `verdict.json`: the outcome of a run.
 *
 * - `pass`: the agent completed, every check passed, and the judge (if on) found nothing unmet.
 * - `fail`: at least one check failed, or the judge found a rubric criterion not met.
 * - `incomplete`: the agent ran out of time or steps before finishing.
 * - `error`: Shakedown's own infrastructure failed; the run says nothing about the docs.
 */
export const VerdictSchema = z.object({
  schemaVersion: SchemaVersionField,
  runId: PathSafeIdSchema,
  status: z.enum(["pass", "fail", "incomplete", "error"]),
  /** Short human-readable reasons, most important first. */
  reasons: z.array(z.string()),
  checks: z.array(CheckResultSchema),
  /** Present when the judge was on and the checks passed (ADR 0032). */
  judge: JudgeResultSchema.optional(),
});
export type Verdict = z.infer<typeof VerdictSchema>;
export type VerdictStatus = Verdict["status"];

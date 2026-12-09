import { z } from "zod";
import { PathSafeIdSchema, SchemaVersionField, SlugSchema, TimestampSchema } from "./common.js";
import { ModelSchema } from "./config.js";
import { HttpUrlSchema } from "./docs.js";
import { VerdictSchema } from "./run.js";

// One `shakedown check <url>` (ADR 0034): the tasks it wrote, the runs it
// made, and what they add up to. Every number here is computed in code.

const Usd = z.number().nonnegative();
/** A share from 0 to 1; null when there was nothing to divide by. */
const Rate = z.number().min(0).max(1).nullable();

export const CheckRunSchema = z.strictObject({
  runId: PathSafeIdSchema,
  taskId: SlugSchema,
  model: ModelSchema,
  status: VerdictSchema.shape.status,
  /**
   * Distinct docs pages the agent fetched successfully: URLs on the docs host,
   * at or under the docs root (or its llms.txt), with a 2xx response.
   */
  docsPagesRead: z.int().nonnegative(),
});
export type CheckRun = z.infer<typeof CheckRunSchema>;

/** One task's runs, summed up. */
export const CheckTaskSummarySchema = z.strictObject({
  taskId: SlugSchema,
  title: z.string(),
  runs: z.int().nonnegative(),
  pass: z.int().nonnegative(),
  fail: z.int().nonnegative(),
  incomplete: z.int().nonnegative(),
  error: z.int().nonnegative(),
  /** Passes over runs that didn't hit an infrastructure error. */
  passRate: Rate,
  /** Mean docs pages read, over runs that didn't hit an infrastructure error. */
  docsPagesRead: z.number().nonnegative().nullable(),
  /** Passing runs that read no docs page: the model may have known the API already. */
  passedWithoutDocs: z.int().nonnegative(),
  /**
   * Code-shaped names the prompt gives away that the docs should teach (ADR
   * 0077): a docs change there can't fail this task. Absent when none.
   */
  promptLeaks: z.array(z.string()).optional(),
});
export type CheckTaskSummary = z.infer<typeof CheckTaskSummarySchema>;

export const CheckSessionSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  checkId: PathSafeIdSchema,
  startUrl: HttpUrlSchema,
  startedAt: TimestampSchema,
  endedAt: TimestampSchema,
  /** The `shakedown generate` record under `<outDir>/generated/`. */
  generationId: PathSafeIdSchema,
  /** Task ideas the generator wrote, and how many survived. */
  tasksRequested: z.int().positive(),
  tasksAccepted: z.int().nonnegative(),
  models: z.array(ModelSchema).min(1),
  repeats: z.int().positive(),
  judge: z.boolean(),
  budgetUsd: z.number().positive(),
  /** `analysis` is the classifier's spend; absent when the check wasn't analysed (ADR 0040). */
  costUsd: z.strictObject({
    generation: Usd,
    agents: Usd,
    judge: Usd,
    analysis: Usd.optional(),
    fixes: Usd.optional(),
    /** Experiments on the fixes (ADR 0042). */
    verify: Usd.optional(),
    total: Usd,
  }),
  runs: z.array(CheckRunSchema),
  tasks: z.array(CheckTaskSummarySchema),
  /** Over every run, the same way as per task. */
  passRate: Rate,
  docsPagesRead: z.number().nonnegative().nullable(),
  passedWithoutDocs: z.int().nonnegative(),
  /** Planned runs that never started, and why. */
  skippedRuns: z.int().nonnegative(),
  stopReason: z.string().optional(),
});
export type CheckSession = z.infer<typeof CheckSessionSchema>;

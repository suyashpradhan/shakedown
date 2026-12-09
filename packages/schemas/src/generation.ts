import { z } from "zod";
import {
  PathSafeIdSchema,
  SchemaVersionField,
  SlugSchema,
  TimestampSchema,
  WorkspacePathSchema,
} from "./common.js";
import { DocsDiscoverySchema, HttpUrlSchema } from "./docs.js";

/**
 * A generated task's reference solution: the files a careful developer would
 * write and the commands they'd run (install, then run the program once).
 * Stored in the generation folder, never in the task folder, so agents don't
 * see it.
 */
export const ReferenceSolutionSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  taskId: SlugSchema,
  files: z.array(z.strictObject({ path: WorkspacePathSchema, content: z.string() })),
  commands: z.array(z.string().min(1)),
});
export type ReferenceSolution = z.infer<typeof ReferenceSolutionSchema>;

/**
 * What happened to one task idea.
 *
 * - `accepted`: its reference solution passed every check in the sandbox, and
 *   the task was written to the tasks folder.
 * - `rejected` at `generate`: the model's task broke a rule (ADR 0030) twice.
 * - `rejected` at `prove`: its reference solution failed its own checks, even
 *   after one repair, or couldn't be run.
 */
export const GenerationTaskSchema = z.strictObject({
  title: z.string(),
  status: z.enum(["accepted", "rejected"]),
  stage: z.enum(["generate", "prove"]),
  /** Absent for ideas rejected before they became a task. */
  taskId: SlugSchema.optional(),
  /** The fact from the docs the task hinges on. */
  whyDocsNeeded: z.string().optional(),
  docsPages: z.array(HttpUrlSchema).default([]),
  /**
   * Code-shaped names the prompt still gives away after one repair, which
   * whyDocsNeeded says only the docs teach (ADR 0077). Absent when none, and
   * in generations from before 9.2.
   */
  promptLeaks: z.array(z.string()).optional(),
  /** Whether the task was sent back to the model after its solution failed. */
  repaired: z.boolean().default(false),
  /** Sandbox runs of its reference solution, oldest first. */
  runIds: z.array(PathSafeIdSchema).default([]),
  /** Why it was rejected. */
  problems: z.array(z.string()).default([]),
  /** Where the accepted task was written. */
  taskDir: z.string().optional(),
});
export type GenerationTask = z.infer<typeof GenerationTaskSchema>;

/** `generation.json`: one `shakedown generate`, from docs URL to written tasks. */
export const GenerationSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  generationId: PathSafeIdSchema,
  startUrl: HttpUrlSchema,
  model: z.string().min(1),
  /** How many tasks were asked for. */
  requested: z.int().min(1),
  startedAt: TimestampSchema,
  endedAt: TimestampSchema,
  /** Model spend, in US dollars. Sandbox runs of reference solutions call no model. */
  costUsd: z.number().nonnegative(),
  pages: z.strictObject({
    read: z.int().nonnegative(),
    skipped: z.int().nonnegative(),
    discovery: DocsDiscoverySchema,
    truncated: z.boolean(),
  }),
  tasks: z.array(GenerationTaskSchema),
});
export type Generation = z.infer<typeof GenerationSchema>;

/** A person's decision on one generated task (`shakedown review`, ADR 0035). */
export const TaskReviewSchema = z.strictObject({
  taskId: SlugSchema,
  /** `delete` removed the task's folder. */
  decision: z.enum(["keep", "delete"]),
  note: z.string().optional(),
  reviewedAt: TimestampSchema,
});
export type TaskReview = z.infer<typeof TaskReviewSchema>;

/** `review.json`, beside `generation.json`: what a person decided about each accepted task. */
export const GenerationReviewSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  reviews: z
    .array(TaskReviewSchema)
    .refine((reviews) => new Set(reviews.map((r) => r.taskId)).size === reviews.length, {
      message: "each task may be reviewed only once",
    }),
});
export type GenerationReview = z.infer<typeof GenerationReviewSchema>;

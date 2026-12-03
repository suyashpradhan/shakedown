import { z } from "zod";
import { SlugSchema } from "./common.js";

/**
 * What is under test. Written by people (in config and task files), so unknown
 * keys are rejected: a typo like `docsURL` fails loudly instead of being ignored.
 */
export const TargetSchema = z.strictObject({
  /** Root of the documentation site. Only http(s) URLs are accepted. */
  docsUrl: z.httpUrl(),
  llmsTxtUrl: z.httpUrl().optional(),
  openApiUrl: z.httpUrl().optional(),
  /** npm (or other registry) package name, e.g. `stripe`. */
  packageName: z.string().min(1).optional(),
  packageVersion: z.string().min(1).optional(),
});
export type Target = z.infer<typeof TargetSchema>;

export const DifficultySchema = z.enum(["easy", "medium", "hard"]);
export type Difficulty = z.infer<typeof DifficultySchema>;

/**
 * The contents of a task's `task.yaml`. The prompt (`prompt.md`), checks and
 * fixtures live next to it in the task folder.
 */
export const TaskManifestSchema = z.strictObject({
  id: SlugSchema,
  title: z.string().min(1).max(200),
  /** Bumped by the author when the task changes meaning; recorded with every run. */
  version: z.int().min(1),
  target: TargetSchema,
  difficulty: DifficultySchema,
  /** Wall-clock limit for the agent, in seconds. */
  timeoutSec: z.int().min(10).max(3600),
  /** Upper bound on agent steps before the run is stopped as incomplete. */
  maxSteps: z.int().min(1).max(1000),
  tags: z.array(SlugSchema).default([]),
});
/** A parsed `task.yaml` (defaults applied). */
export type TaskManifest = z.infer<typeof TaskManifestSchema>;
/** What an author may write in `task.yaml` (optional fields may be omitted). */
export type TaskManifestInput = z.input<typeof TaskManifestSchema>;

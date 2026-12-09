import { z } from "zod";
import { CheckSpecSchema } from "./check.js";
import { HostnameSchema, SlugSchema } from "./common.js";
import { HttpUrlSchema } from "./docs.js";
import { RubricCriterionSchema } from "./judge.js";
import { SandboxProfileSchema } from "./sandbox.js";

/**
 * What is under test. Written by people (in config and task files), so unknown
 * keys are rejected: a typo like `docsURL` fails loudly instead of being ignored.
 */
export const TargetSchema = z.strictObject({
  /**
   * Root of the documentation site. Only http(s) URLs are accepted, including
   * docs served on this machine (`http://localhost:4010/docs`, ADR 0071).
   */
  docsUrl: HttpUrlSchema,
  llmsTxtUrl: HttpUrlSchema.optional(),
  openApiUrl: HttpUrlSchema.optional(),
  /** npm (or other registry) package name, e.g. `stripe`. */
  packageName: z.string().min(1).optional(),
  packageVersion: z.string().min(1).optional(),
});
export type Target = z.infer<typeof TargetSchema>;

export const DifficultySchema = z.enum(["easy", "medium", "hard"]);
export type Difficulty = z.infer<typeof DifficultySchema>;

/**
 * The contents of a task's `task.yaml`, checks included. The prompt
 * (`prompt.md`) and the starting files (`fixtures/`) live next to it.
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
  /**
   * API hosts the agent may call, e.g. `api.open-meteo.com`. The docs site's
   * host is allowed automatically; everything else is blocked by the proxy.
   */
  hosts: z.array(HostnameSchema).default([]),
  /**
   * Docs pages a developer would need to read to do the task. Generated tasks
   * list the pages they were written from; Phase 3 checks whether agents read them.
   */
  docsPages: z.array(HttpUrlSchema).default([]),
  /**
   * The sandbox profile this task needs, e.g. `python` for a Python SDK's
   * docs (ADR 0075). Absent: the config's `sandbox.profile`, else `node`.
   */
  toolchain: SandboxProfileSchema.optional(),
  /** How success is decided. At least one: a task with no checks verifies nothing. */
  checks: z
    .array(CheckSpecSchema)
    .min(1)
    .refine((checks) => new Set(checks.map((c) => c.id)).size === checks.length, {
      message: "each check id may appear only once",
    }),
  /**
   * What a reviewer must judge that checks can't. Read by the judge, when it's
   * on, for runs that passed every check (ADR 0032).
   */
  rubric: z
    .array(RubricCriterionSchema)
    .max(10)
    .default([])
    .refine((rubric) => new Set(rubric.map((c) => c.id)).size === rubric.length, {
      message: "each rubric id may appear only once",
    }),
});
/** A parsed `task.yaml` (defaults applied). */
export type TaskManifest = z.infer<typeof TaskManifestSchema>;
/** What an author may write in `task.yaml` (optional fields may be omitted). */
export type TaskManifestInput = z.input<typeof TaskManifestSchema>;

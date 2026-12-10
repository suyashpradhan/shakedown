import { z } from "zod";
import { PathSafeIdSchema, SchemaVersionField, SlugSchema, TimestampSchema } from "./common.js";
import { ModelSchema } from "./config.js";
import { FixKindSchema } from "./fix.js";

// Experiments (ADR 0042): a fix's tasks re-run in two arms, the baseline and
// the fix, and the lift between them measured in code. Saved by
// `shakedown verify` to the check's `experiments.json`.

/** One arm's runs: how many passed, out of those that say something about the docs. */
export const ArmTallySchema = z.strictObject({
  passed: z.int().nonnegative(),
  /** Runs that ended in pass, fail or incomplete. Infrastructure errors aren't counted. */
  counted: z.int().nonnegative(),
  /** Runs that hit an infrastructure error, left out of the rate. */
  errors: z.int().nonnegative(),
  /**
   * Counted runs that met the arm's version of what the fix changes: for a
   * docs patch, runs that fetched the page the proxy served (as read in the
   * baseline, patched in the fix arm); for an AGENTS.md, fix-arm runs whose
   * model was sent its text (the baseline has none, so 0). Lift from runs
   * that never met the fix says little about the fix.
   */
  reached: z.int().nonnegative(),
  runIds: z.array(PathSafeIdSchema),
});
export type ArmTally = z.infer<typeof ArmTallySchema>;

/**
 * The fix arm's pass rate minus the baseline's, with a 95% interval
 * (Newcombe's method, from Wilson intervals). Null when an arm has no counted runs.
 */
export const LiftSchema = z.strictObject({
  baselineRate: z.number().min(0).max(1),
  fixRate: z.number().min(0).max(1),
  /** In -1 to 1: +0.4 is 40 percentage points better. */
  lift: z.number().min(-1).max(1),
  low: z.number().min(-1).max(1),
  high: z.number().min(-1).max(1),
  confidence: z.literal(0.95),
});
export type Lift = z.infer<typeof LiftSchema>;

/**
 * - `improved`: the interval is above 0, so the lift holds across repeats.
 * - `worse`: the interval is below 0: the fix made things worse.
 * - `inconclusive`: the interval includes 0, or an arm had no counted runs.
 */
export const ExperimentOutcomeSchema = z.enum(["improved", "worse", "inconclusive"]);
export type ExperimentOutcome = z.infer<typeof ExperimentOutcomeSchema>;

const Usd = z.number().nonnegative();

export const ExperimentRecordSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("measured"),
    /** Folder-safe: `<time>-<fixId>`. Runs carry it in `meta.json`. */
    experimentId: PathSafeIdSchema,
    fixId: SlugSchema,
    findingId: SlugSchema,
    kind: FixKindSchema,
    /**
     * Hash of the fix's change as it was run. A fix written again for the same
     * finding keeps its id, so this tells whether the record is about the fix
     * now in fixes.json. Absent from records saved before it existed.
     */
    fixHash: z.string().min(1).optional(),
    models: z.array(ModelSchema).min(1),
    /** Runs per task, model and arm that were planned. */
    repeats: z.int().min(1),
    /**
     * Always true for now: the tasks are the finding's own, which the fixer
     * saw, so the lift is an optimistic estimate of how the fix helps other tasks.
     */
    sameTasks: z.literal(true),
    /**
     * What a run must do to count as a success. `pass` (or absent, before it
     * existed): pass its checks. `pass_without_workaround`: pass without
     * working around the docs, for a `docs_contradict_code` finding, whose
     * runs already passed (ADR 0078). `pass_without_recovered_error`: pass
     * without hitting the API errors the finding's passing runs recovered
     * from (ADR 0079).
     */
    measure: z.enum(["pass", "pass_without_workaround", "pass_without_recovered_error"]).optional(),
    tasks: z.array(
      z.strictObject({ taskId: SlugSchema, baseline: ArmTallySchema, fix: ArmTallySchema }),
    ),
    baseline: ArmTallySchema,
    fix: ArmTallySchema,
    lift: LiftSchema.nullable(),
    outcome: ExperimentOutcomeSchema,
    /** True when the outcome isn't `inconclusive`. */
    reliable: z.boolean(),
    costUsd: Usd,
    startedAt: TimestampSchema,
    endedAt: TimestampSchema,
    /** Why runs stopped early (the budget, the provider refusing the key), if they did. */
    stopReason: z.string().optional(),
  }),
  z.strictObject({
    /** A fix in the product (an error message): re-running agents can't test it. */
    status: z.literal("not_verifiable"),
    fixId: SlugSchema,
    findingId: SlugSchema,
    kind: FixKindSchema,
    /**
     * Hash of the fix's change as it was run. A fix written again for the same
     * finding keeps its id, so this tells whether the record is about the fix
     * now in fixes.json. Absent from records saved before it existed.
     */
    fixHash: z.string().min(1).optional(),
    reason: z.string().min(1),
  }),
  z.strictObject({
    /** Not run: no budget left, the page or tasks are gone, or the patch no longer applies. */
    status: z.literal("skipped"),
    fixId: SlugSchema,
    findingId: SlugSchema,
    kind: FixKindSchema,
    /**
     * Hash of the fix's change as it was run. A fix written again for the same
     * finding keeps its id, so this tells whether the record is about the fix
     * now in fixes.json. Absent from records saved before it existed.
     */
    fixHash: z.string().min(1).optional(),
    reason: z.string().min(1),
  }),
]);
export type ExperimentRecord = z.infer<typeof ExperimentRecordSchema>;

/** `experiments.json`, beside a check's `fixes.json`: one record per fix verified. */
export const CheckExperimentsSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  checkId: PathSafeIdSchema,
  updatedAt: TimestampSchema,
  /** In `fixes.json` order. A later `shakedown verify` replaces a fix's record. */
  experiments: z.array(ExperimentRecordSchema),
});
export type CheckExperiments = z.infer<typeof CheckExperimentsSchema>;

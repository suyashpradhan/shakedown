import { z } from "zod";
import { FindingCategorySchema } from "./analysis.js";
import {
  PathSafeIdSchema,
  SchemaVersionField,
  Sha256Schema,
  SlugSchema,
  TimestampSchema,
} from "./common.js";
import { HttpUrlSchema } from "./docs.js";

// Fixes (ADR 0041): one proposed change per finding, matched to where the
// finding says the fix goes. Saved by `shakedown fix` to the check's
// `fixes.json`, and verified later by re-running the tasks with it applied.

/** What a fix changes. Only docs patches and agent files can be verified by re-running. */
export const FixKindSchema = z.enum(["docs_patch", "agents_file", "error_message"]);
export type FixKind = z.infer<typeof FixKindSchema>;

/**
 * One anchored edit to a docs page: `quote` is exact text that occurs once on
 * the page as Shakedown read it. `replace` swaps it for `text`; `insert_after`
 * keeps it and adds `text` right after it.
 */
export const DocsEditSchema = z.strictObject({
  op: z.enum(["replace", "insert_after"]),
  quote: z.string().min(1),
  text: z.string(),
});
export type DocsEdit = z.infer<typeof DocsEditSchema>;

export const FixChangeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("docs_patch"),
    pageUrl: HttpUrlSchema,
    /** The page map's hash of the page the edits apply to, so a changed page is noticed. */
    pageHash: Sha256Schema,
    edits: z.array(DocsEditSchema).min(1),
    /** A unified diff of the page's markdown, before and after. */
    diff: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("agents_file"),
    /** Put in the agent's workspace before it starts. */
    path: z.literal("AGENTS.md"),
    content: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("error_message"),
    /** The request that got the unhelpful answer, as the runs show it. */
    request: z.string().min(1),
    /** What the API answered, as far as the runs show it. */
    current: z.string(),
    proposed: z.string().min(1),
  }),
]);
export type FixChange = z.infer<typeof FixChangeSchema>;

const Usd = z.number().nonnegative();

/** What the fixer did for one finding. */
export const FixRecordSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("proposed"),
    /** The finding's id and a suffix for the kind, e.g. `docs-gap-3f2a1c9e-patch`. */
    id: SlugSchema,
    findingId: SlugSchema,
    change: FixChangeSchema,
    /** Whether re-running the tasks can test it: false for error messages, which live in the product. */
    verifiable: z.boolean(),
    /** The fix in one line. */
    summary: z.string().min(1),
    /** Why it addresses the finding's root cause. */
    rationale: z.string().min(1),
    /** Labels of what the fix relies on, all of them shown to the model. */
    evidence: z.array(z.string()).min(1),
    /** Labels the model cited that weren't shown. */
    unknownCitations: z.array(z.string()),
    model: z.string().min(1),
    costUsd: Usd,
    cached: z.boolean(),
    /** 2 when the first answer broke a rule and was sent back once. */
    attempts: z.int().min(1).max(2),
  }),
  z.strictObject({
    /** Both answers broke a rule that code checks. */
    status: z.literal("rejected"),
    findingId: SlugSchema,
    kind: FixKindSchema,
    problems: z.array(z.string().min(1)).min(1),
    model: z.string().min(1),
    costUsd: Usd,
    attempts: z.int().min(1).max(2),
  }),
  z.strictObject({
    /** The model call failed or the budget ran out. */
    status: z.literal("skipped"),
    findingId: SlugSchema,
    reason: z.string().min(1),
    model: z.string().min(1),
    costUsd: Usd,
  }),
  z.strictObject({
    /** The finding's fix isn't in the docs, an agent file or an error message. */
    status: z.literal("not_fixable"),
    findingId: SlugSchema,
    category: FindingCategorySchema,
    reason: z.string().min(1),
  }),
]);
export type FixRecord = z.infer<typeof FixRecordSchema>;

/** `fixes.json`, beside a check's `analysis.json`: one record per finding the fixer was asked about. */
export const CheckFixesSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  checkId: PathSafeIdSchema,
  updatedAt: TimestampSchema,
  /** In the analysis's finding order. A later `shakedown fix` replaces a finding's record. */
  fixes: z.array(FixRecordSchema),
});
export type CheckFixes = z.infer<typeof CheckFixesSchema>;

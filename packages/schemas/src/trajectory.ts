import { z } from "zod";
import { TextPreviewSchema, TimestampSchema } from "./common.js";

const stepBase = {
  /** Position in the trajectory, starting at 0, with no gaps. */
  index: z.int().nonnegative(),
  at: TimestampSchema,
};

/**
 * One normalized step of a run: a line of `trajectory.jsonl`. Every agent
 * adapter maps its own event format onto these kinds, so analysis and the
 * dashboard never need to know which agent produced a run.
 *
 * When an adapter recognizes a tool (a shell command, a file edit), it emits
 * the specific `shell` or `file_edit` step instead of a generic `tool_call`.
 */
export const TrajectoryStepSchema = z.discriminatedUnion("kind", [
  z.object({
    ...stepBase,
    kind: z.literal("message"),
    role: z.enum(["user", "assistant", "system"]),
    text: z.string(),
  }),
  z.object({
    ...stepBase,
    kind: z.literal("reasoning"),
    text: z.string(),
  }),
  z.object({
    ...stepBase,
    kind: z.literal("tool_call"),
    callId: z.string().min(1),
    tool: z.string().min(1),
    input: z.unknown(),
  }),
  z.object({
    ...stepBase,
    kind: z.literal("tool_result"),
    callId: z.string().min(1),
    output: TextPreviewSchema,
    isError: z.boolean(),
  }),
  z.object({
    ...stepBase,
    kind: z.literal("shell"),
    callId: z.string().min(1).optional(),
    command: z.string(),
    /** Absent when the command was killed or its exit status is unknown. */
    exitCode: z.int().optional(),
    output: TextPreviewSchema.optional(),
  }),
  z.object({
    ...stepBase,
    kind: z.literal("file_edit"),
    callId: z.string().min(1).optional(),
    path: z.string().min(1),
    operation: z.enum(["create", "modify", "delete"]),
  }),
  z.object({
    ...stepBase,
    kind: z.literal("http"),
    /** The `id` of the matching line in `http.jsonl`. */
    exchangeId: z.string().min(1),
  }),
  z.object({
    ...stepBase,
    kind: z.literal("error"),
    source: z.enum(["agent", "runner", "proxy"]),
    message: z.string(),
  }),
  z.object({
    ...stepBase,
    kind: z.literal("usage"),
    inputTokens: z.int().nonnegative(),
    outputTokens: z.int().nonnegative(),
    /** As reported by the agent or provider; absent when unknown. */
    costUsd: z.number().nonnegative().optional(),
  }),
]);
export type TrajectoryStep = z.infer<typeof TrajectoryStepSchema>;
export type TrajectoryStepKind = TrajectoryStep["kind"];

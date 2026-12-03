import { z } from "zod";
import {
  HostnameSchema,
  HttpMethodSchema,
  RegexSourceSchema,
  SlugSchema,
  WorkspacePathSchema,
} from "./common.js";

// Every check has a stable id (referenced by results and findings) and a
// sentence a human reads in reports.
const checkBase = {
  id: SlugSchema,
  description: z.string().min(1).max(500),
};

const commandTimeoutSec = z.int().min(1).max(600).default(60);

/**
 * A deterministic pass/fail assertion, as data. Checks are data rather than
 * code so that generated tasks (Phase 2) can't run arbitrary code on the host.
 *
 * - Workspace checks read the agent's final files.
 * - Command checks run inside the sandbox after the agent stops (`sh -c`).
 * - HTTP checks read the proxy's record of what the agent actually sent.
 */
export const CheckSpecSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...checkBase,
    type: z.literal("fileExists"),
    path: WorkspacePathSchema,
  }),
  z.strictObject({
    ...checkBase,
    type: z.literal("fileContains"),
    path: WorkspacePathSchema,
    /** Plain substring by default; a regular expression when `regex` is true. */
    pattern: z.string().min(1),
    regex: z.boolean().default(false),
  }),
  z.strictObject({
    ...checkBase,
    type: z.literal("commandSucceeds"),
    command: z.string().min(1),
    timeoutSec: commandTimeoutSec,
  }),
  z.strictObject({
    ...checkBase,
    type: z.literal("commandOutputMatches"),
    command: z.string().min(1),
    pattern: RegexSourceSchema,
    stream: z.enum(["stdout", "stderr", "both"]).default("stdout"),
    timeoutSec: commandTimeoutSec,
  }),
  z.strictObject({
    ...checkBase,
    type: z.literal("httpRequestMade"),
    host: HostnameSchema,
    method: HttpMethodSchema.optional(),
    /** Regular expression matched against the request path (and query). */
    pathPattern: RegexSourceSchema.optional(),
    /** Required response status; any status counts when omitted. */
    status: z.int().min(100).max(599).optional(),
  }),
  z.strictObject({
    ...checkBase,
    type: z.literal("noHttpErrorsFrom"),
    host: HostnameSchema,
  }),
]);
export type CheckSpec = z.infer<typeof CheckSpecSchema>;
export type CheckSpecInput = z.input<typeof CheckSpecSchema>;
export type CheckType = CheckSpec["type"];

/**
 * The outcome of one check. `error` means the check itself couldn't run (for
 * example the sandbox was gone), which is different from the agent failing it.
 */
export const CheckResultSchema = z.object({
  checkId: SlugSchema,
  status: z.enum(["pass", "fail", "error"]),
  /** What was observed, in one or two sentences a human can verify. */
  evidence: z.string(),
  durationMs: z.int().nonnegative(),
});
export type CheckResult = z.infer<typeof CheckResultSchema>;

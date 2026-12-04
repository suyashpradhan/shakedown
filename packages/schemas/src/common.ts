import { z } from "zod";

/**
 * Version of every JSON file Shakedown writes (run metadata, verdicts, report
 * bundles), stored as `schemaVersion`. JSONL files in a run folder are governed
 * by that run's `meta.json`. Bump on any breaking change so readers can detect
 * and migrate old data.
 */
export const SCHEMA_VERSION = 1;

/** The `schemaVersion` field of a file written by this version of Shakedown. */
export const SchemaVersionField = z.literal(SCHEMA_VERSION);

/** UTC timestamp in ISO 8601, e.g. `2026-12-03T14:00:00.000Z`. */
export const TimestampSchema = z.iso.datetime();

/**
 * Lowercase words joined by single hyphens, e.g. `send-email-attachment`.
 * Used for task, check and agent ids: safe in file names, URLs and Docker labels.
 */
export const SlugSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "use lowercase letters, digits and single hyphens");

/** An id that is safe as a single folder name and a Docker label value. */
export const PathSafeIdSchema = z
  .string()
  .max(128)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "use lowercase letters, digits and hyphens");

/** A SHA-256 digest as 64 lowercase hex characters. */
export const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/, "expected a SHA-256 hex digest");

/** A hostname such as `api.stripe.com`: lowercase, no scheme, port or path. */
export const HostnameSchema = z
  .string()
  .max(253)
  .regex(
    /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/,
    "expected a lowercase hostname without scheme, port or path",
  );

/**
 * An HTTP method a task author writes in a check, e.g. `GET`, `POST`. Strict on
 * purpose: `get` is almost certainly a typo for `GET`.
 */
export const HttpMethodSchema = z.string().regex(/^[A-Z]+$/, "expected an uppercase HTTP method");

/**
 * A method the proxy recorded: whatever the agent sent, so any token HTTP
 * allows (RFC 9110), e.g. `M-SEARCH`. Agents choose methods, and a recording
 * must never fail to load because of one.
 */
export const RecordedHttpMethodSchema = z
  .string()
  .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, "expected an HTTP method token");

/**
 * A path relative to the task workspace, e.g. `src/index.ts`. Absolute paths
 * and `..` segments are rejected so a check can never point outside the workspace.
 */
export const WorkspacePathSchema = z
  .string()
  .min(1)
  .refine((path) => !path.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(path), {
    message: "must be relative to the workspace, not absolute",
  })
  .refine((path) => !path.split(/[\\/]/).includes(".."), {
    message: "must not contain '..' segments",
  });

/** A JavaScript regular expression source that compiles, e.g. `checkout\\.stripe\\.com`. */
export const RegexSourceSchema = z
  .string()
  .min(1)
  .refine(
    (source) => {
      try {
        new RegExp(source);
        return true;
      } catch {
        return false;
      }
    },
    { message: "is not a valid regular expression" },
  );

/**
 * A size-limited preview of an HTTP body or command output. Large content is
 * truncated so artifacts stay small; `totalBytes` keeps the real size.
 */
export const TextPreviewSchema = z.object({
  text: z.string(),
  totalBytes: z.int().nonnegative(),
  truncated: z.boolean(),
  contentType: z.string().optional(),
});
export type TextPreview = z.infer<typeof TextPreviewSchema>;

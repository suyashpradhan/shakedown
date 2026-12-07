import { z } from "zod";

/**
 * Who has to act to fix an error. The CLI turns this into an exit code, so a
 * script can tell "fix your config" from "start Docker" from "file a bug".
 *
 * - `usage`: the caller's doing: a bad argument, or a check the caller stopped.
 * - `config`: a config or task file is wrong.
 * - `environment`: something outside Shakedown is missing or broken (Docker, network, keys).
 * - `internal`: a bug in Shakedown.
 */
export type ErrorCategory = "usage" | "config" | "environment" | "internal";

/**
 * Every error code Shakedown can raise, and its category. A code is stable once
 * released: scripts and docs refer to it. Codes are added as features need them.
 */
export const ERROR_CODES = {
  INVALID_ARGUMENT: "usage",
  CONFIG_NOT_FOUND: "config",
  INVALID_CONFIG: "config",
  INVALID_TASK: "config",
  MISSING_SECRET: "environment",
  LIVE_KEY_REFUSED: "environment",
  DOCKER_UNAVAILABLE: "environment",
  IMAGE_BUILD_FAILED: "environment",
  SANDBOX_FAILED: "environment",
  CLEANUP_FAILED: "environment",
  RUN_UNREADABLE: "environment",
  LLM_FAILED: "environment",
  DOCS_UNREADABLE: "environment",
  BUDGET_EXCEEDED: "config",
  SHARE_FAILED: "environment",
  /** The caller's AbortSignal stopped it. */
  ABORTED: "usage",
  INTERNAL: "internal",
} as const satisfies Record<string, ErrorCategory>;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ShakedownErrorOptions {
  /** One sentence telling the user what to do next. */
  hint?: string;
  /** The underlying error, kept for debugging and `--verbose` output. */
  cause?: unknown;
}

/**
 * An expected failure with a stable code, a category and an optional hint.
 * Anything thrown that is not a ShakedownError is treated as a bug.
 *
 * The category comes from the code, so the two can never disagree.
 */
export class ShakedownError extends Error {
  override readonly name = "ShakedownError";
  readonly code: ErrorCode;
  readonly category: ErrorCategory;
  readonly hint: string | undefined;

  constructor(code: ErrorCode, message: string, options: ShakedownErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.code = code;
    this.category = ERROR_CODES[code];
    this.hint = options.hint;
  }
}

/**
 * Validates `input` against `schema` and returns the parsed value, or throws a
 * ShakedownError listing every problem with its path, e.g.
 *
 *     tasks/send-email/task.yaml is invalid:
 *     ✖ Invalid input: expected number, received string
 *       → at timeoutSec
 */
export function parseOrThrow<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
  options: { code: ErrorCode; source: string; hint?: string },
): z.output<Schema> {
  const result = schema.safeParse(input);
  if (result.success) {
    return result.data;
  }
  throw new ShakedownError(
    options.code,
    `${options.source} is invalid:\n${z.prettifyError(result.error)}`,
    { hint: options.hint, cause: result.error },
  );
}

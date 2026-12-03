import type { ErrorCategory } from "@shakedown-dev/core";

/**
 * Process exit codes for the `shakedown` command. Scripts and CI rely on these,
 * so they are part of the public contract (documented in docs/cli.md).
 */
export const ExitCode = {
  /** Everything ran and met the configured threshold. */
  Success: 0,
  /** Runs completed, but tasks failed below the configured threshold. */
  TasksFailed: 1,
  /** The command line or the config file is invalid. Fix the input and retry. */
  UsageOrConfigError: 2,
  /** The machine isn't ready: Docker not running, image missing, key not set, etc. */
  EnvironmentError: 3,
  /**
   * A bug in Shakedown itself (an error nothing anticipated). Kept apart from 1 so
   * CI never reads a crash as "your tasks failed". 70 is EX_SOFTWARE from BSD
   * sysexits.h, the conventional code for an internal software error.
   */
  InternalError: 70,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

/**
 * The exit code for a ShakedownError of the given category. The only place this
 * mapping exists, so a new category can't be added without choosing its code:
 * the `never` check below stops the build.
 */
export function exitCodeFor(category: ErrorCategory): ExitCode {
  switch (category) {
    case "usage":
    case "config":
      return ExitCode.UsageOrConfigError;
    case "environment":
      return ExitCode.EnvironmentError;
    case "internal":
      return ExitCode.InternalError;
    default: {
      const unhandled: never = category;
      throw new Error(`no exit code for error category ${String(unhandled)}`);
    }
  }
}

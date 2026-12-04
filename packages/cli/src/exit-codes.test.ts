import type { ErrorCategory } from "@shakedown-dev/core";
import { describe, expect, it } from "vitest";
import { ExitCode, exitCodeFor } from "./exit-codes.js";

describe("exitCodeFor", () => {
  it.each<[ErrorCategory, ExitCode]>([
    ["usage", ExitCode.UsageOrConfigError],
    ["config", ExitCode.UsageOrConfigError],
    ["environment", ExitCode.EnvironmentError],
    ["internal", ExitCode.InternalError],
  ])("maps %s to %i", (category, code) => {
    expect(exitCodeFor(category)).toBe(code);
  });

  it("never maps an error to 0 or 1, which mean the tasks themselves ran", () => {
    for (const category of ["usage", "config", "environment", "internal"] as const) {
      expect([ExitCode.Success, ExitCode.TasksFailed]).not.toContain(exitCodeFor(category));
    }
  });
});

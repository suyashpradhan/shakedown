import { SHAKEDOWN_VERSION, ShakedownError } from "@shakedown-dev/core";
import { describe, expect, it } from "vitest";
import { ExitCode } from "./exit-codes.js";
import { type CliIo, formatInternalError, handleError, run } from "./program.js";

function capture(): CliIo & { out: () => string; err: () => string } {
  let out = "";
  let err = "";
  return {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
    out: () => out,
    err: () => err,
  };
}

// run() takes argv in process.argv form: [node, script, ...userArgs].
const argv = (...args: string[]) => ["node", "shakedown", ...args];

describe("shakedown CLI", () => {
  it.each([["-v"], ["--version"]])("%s prints the version and exits 0", async (flag) => {
    const io = capture();
    expect(await run(argv(flag), io)).toBe(ExitCode.Success);
    expect(io.out()).toBe(`${SHAKEDOWN_VERSION}\n`);
    expect(io.err()).toBe("");
  });

  it("--help prints usage to stdout and exits 0", async () => {
    const io = capture();
    expect(await run(argv("--help"), io)).toBe(ExitCode.Success);
    expect(io.out()).toContain("Usage: shakedown");
    expect(io.out()).toContain("Send real coding agents through your docs and APIs");
  });

  it("with no arguments shows help instead of doing nothing", async () => {
    const io = capture();
    expect(await run(argv(), io)).toBe(ExitCode.Success);
    expect(io.out()).toContain("Usage: shakedown");
  });

  it("an unknown option is a usage error (exit 2) with a hint on stderr", async () => {
    const io = capture();
    expect(await run(argv("--nope"), io)).toBe(ExitCode.UsageOrConfigError);
    expect(io.err()).toContain("unknown option '--nope'");
    expect(io.err()).toContain("shakedown --help");
    expect(io.out()).toBe("");
  });

  it("a misspelled option suggests the right one", async () => {
    const io = capture();
    expect(await run(argv("--hepl"), io)).toBe(ExitCode.UsageOrConfigError);
    expect(io.err()).toContain("Did you mean --help?");
  });

  it("an unknown command is reported as such, not as 'too many arguments'", async () => {
    const io = capture();
    expect(await run(argv("frobnicate"), io)).toBe(ExitCode.UsageOrConfigError);
    expect(io.err()).toContain("unknown command 'frobnicate'");
  });
});

describe("internal errors", () => {
  it("use a code distinct from every user-facing outcome", () => {
    const others: number[] = [
      ExitCode.Success,
      ExitCode.TasksFailed,
      ExitCode.UsageOrConfigError,
      ExitCode.EnvironmentError,
    ];
    expect(others).not.toContain(ExitCode.InternalError);
  });

  it("say it's a bug, where to report it, and include the stack", () => {
    const message = formatInternalError(new Error("kaboom"));
    expect(message).toContain("bug in Shakedown");
    expect(message).toContain("github.com/suyashpradhan/shakedown/issues");
    expect(message).toContain("Error: kaboom");
    expect(message).toMatch(/at .+program\.test\.ts/); // a stack frame
  });

  it("handle thrown values that aren't Error objects", () => {
    expect(formatInternalError("just a string")).toContain("just a string");
  });
});

describe("handleError", () => {
  it("prints the code, message and hint for a config error and exits 2", () => {
    const io = capture();
    const error = new ShakedownError("INVALID_TASK", "tasks/x/task.yaml is invalid", {
      hint: "See docs/task-format.md.",
    });
    expect(handleError(error, io)).toBe(ExitCode.UsageOrConfigError);
    expect(io.err()).toBe(
      "error [INVALID_TASK]: tasks/x/task.yaml is invalid\nhint: See docs/task-format.md.\n",
    );
    expect(io.out()).toBe("");
  });

  it("omits the hint line when there is no hint", () => {
    const io = capture();
    handleError(new ShakedownError("INVALID_ARGUMENT", "--repeat must be at least 1"), io);
    expect(io.err()).toBe("error [INVALID_ARGUMENT]: --repeat must be at least 1\n");
  });

  it("exits 3 for an environment problem", () => {
    const error = new ShakedownError("DOCKER_UNAVAILABLE", "Docker is not running");
    expect(handleError(error, capture())).toBe(ExitCode.EnvironmentError);
  });

  it("reports an internal ShakedownError as a bug and exits 70", () => {
    const io = capture();
    const error = new ShakedownError("INTERNAL", "trajectory index skipped from 3 to 5");
    expect(handleError(error, io)).toBe(ExitCode.InternalError);
    expect(io.err()).toContain("bug in Shakedown");
    expect(io.err()).toContain("trajectory index skipped from 3 to 5");
  });

  it("rethrows anything it doesn't recognize, for bin.ts to report as a bug", () => {
    const surprise = new TypeError("cannot read properties of undefined");
    expect(() => handleError(surprise, capture())).toThrow(surprise);
  });
});

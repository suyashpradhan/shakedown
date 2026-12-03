import { SHAKEDOWN_VERSION } from "@shakedown-dev/core";
import { describe, expect, it } from "vitest";
import { ExitCode } from "./exit-codes.js";
import { type CliIo, run } from "./program.js";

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

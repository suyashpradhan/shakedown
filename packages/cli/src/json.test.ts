import { SCHEMA_VERSION, ShakedownError } from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import { jsonError, wantsJson } from "./json.js";
import { run } from "./program.js";

function io() {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (t: string) => {
        out += t;
      },
      stderr: (t: string) => {
        err += t;
      },
      color: true,
    },
    out: () => out,
    err: () => err,
  };
}

describe("--json", () => {
  it("is read from the command line before parsing, but not after --", () => {
    expect(wantsJson(["node", "shakedown", "run", "--json"])).toBe(true);
    expect(wantsJson(["node", "shakedown", "run"])).toBe(false);
    expect(wantsJson(["node", "shakedown", "run", "--", "--json"])).toBe(false);
  });

  it("turns a usage error into JSON on stdout, with the message on stderr as before", async () => {
    const h = io();
    expect(await run(["node", "shakedown", "run", "--json", "--bogus"], h.io)).toBe(2);
    const parsed = JSON.parse(h.out());
    expect(parsed).toMatchObject({
      schemaVersion: SCHEMA_VERSION,
      ok: false,
      error: { code: "USAGE", category: "usage", message: "unknown option '--bogus'" },
    });
    expect(h.err()).toContain("unknown option");
  });

  it("still prints help when it's asked for, with no JSON error after it", async () => {
    const h = io();
    expect(await run(["node", "shakedown", "check", "--help", "--json"], h.io)).toBe(0);
    expect(h.out()).toContain("Usage: shakedown check");
    expect(h.out()).toContain("--smoke");
    expect(h.out()).not.toMatch(/"ok"\s*:/);
  });

  it("is offered by every command that isn't interactive", async () => {
    for (const command of [
      "demo",
      "doctor",
      "run",
      "generate",
      "check",
      "analyze",
      "fix",
      "verify",
      "calibrate",
    ]) {
      const h = io();
      await run(["node", "shakedown", command, "--help"], h.io);
      expect(h.out(), command).toContain("--json");
    }
  });

  it("names every kind of error", () => {
    expect(jsonError(new ShakedownError("INVALID_CONFIG", "bad", { hint: "fix it" }))).toEqual({
      code: "INVALID_CONFIG",
      category: "config",
      message: "bad",
      hint: "fix it",
    });
    expect(jsonError(new TypeError("oops"))).toMatchObject({
      code: "INTERNAL",
      category: "internal",
      message: "oops",
    });
  });
});

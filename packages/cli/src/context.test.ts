import { describe, expect, it } from "vitest";
import { createContext, inCi, type LiveTarget } from "./context.js";

describe("createContext", () => {
  it("keeps the live view on stderr with --json, but never sends results through it", () => {
    const live = { stream: process.stderr, color: true, stdoutIsTerminal: true } as LiveTarget;
    const ctx = createContext({ stdout: () => {}, stderr: () => {}, live }, undefined, {
      json: true,
    });
    expect(ctx.io.live).toEqual({ ...live, stdoutIsTerminal: false });
  });
});

describe("inCi", () => {
  it("reads CI as most CI services set it", () => {
    expect(inCi({ CI: "true" })).toBe(true);
    expect(inCi({ CI: "1" })).toBe(true);
    expect(inCi({ CI: "woodpecker" })).toBe(true);
    expect(inCi({})).toBe(false);
    expect(inCi({ CI: "" })).toBe(false);
    expect(inCi({ CI: "0" })).toBe(false);
    expect(inCi({ CI: "False" })).toBe(false);
  });
});

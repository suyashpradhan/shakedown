import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as core from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import * as shakedown from "./index.js";

// The package people install (ADR 0073): it must offer everything core does,
// and its command must be the CLI's.

describe("@shakedownhq/shakedown", () => {
  it("exports everything @shakedownhq/core does, and nothing else", () => {
    expect(Object.keys(shakedown).sort()).toEqual(Object.keys(core).sort());
    expect(shakedown.createShakedown).toBe(core.createShakedown);
  });

  it("runs the shakedown command", () => {
    const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
    const version = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ).version;
    expect(execFileSync(process.execPath, [bin, "--version"], { encoding: "utf8" }).trim()).toBe(
      version,
    );
  });

  it("shares its version with the packages it's made of", () => {
    const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
    const own = read("../package.json");
    for (const sibling of ["cli", "core"]) {
      expect(read(`../../${sibling}/package.json`).version).toBe(own.version);
    }
  });
});

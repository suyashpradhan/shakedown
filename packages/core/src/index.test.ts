import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as core from "./index.js";

describe("SHAKEDOWN_VERSION", () => {
  it("matches the version in this package's package.json", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    expect(manifest).toMatchObject({ version: core.SHAKEDOWN_VERSION });
  });

  it("is a semver version string", () => {
    expect(core.SHAKEDOWN_VERSION).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
  });
});

describe("public API", () => {
  it("re-exports schemas, so users only need @shakedown-dev/core", () => {
    expect(core.SCHEMA_VERSION).toBeTypeOf("number");
  });
});

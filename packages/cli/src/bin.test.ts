import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION, SHAKEDOWN_VERSION } from "@shakedown-dev/core";
import { describe, expect, it } from "vitest";

// Runs the compiled binary in a real Node process, the way a user would.
// `pnpm test` builds first, so dist/ is always current.
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));

describe("shakedown binary", () => {
  it("starts and prints the version it was built with", () => {
    const stdout = execFileSync(process.execPath, [bin], { encoding: "utf8" });
    expect(stdout).toBe(`shakedown ${SHAKEDOWN_VERSION} (schema v${SCHEMA_VERSION})\n`);
  });
});

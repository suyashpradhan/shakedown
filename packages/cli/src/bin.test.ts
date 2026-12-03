import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SHAKEDOWN_VERSION } from "@shakedown-dev/core";
import { describe, expect, it } from "vitest";

// Runs the compiled binary in a real Node process, the way a user would.
// This covers what program.test.ts can't: the shebang, ESM resolution across
// workspace packages, and the real process exit code.
// `pnpm test` builds first, so dist/ is always current.
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
// spawnSync blocks the event loop, so Vitest's own timeout can't interrupt it.
// The explicit timeout kills a hung child instead of hanging the whole run.
const shakedown = (...args: string[]) =>
  spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", timeout: 10_000 });

describe("shakedown binary", () => {
  it("--version prints the version and exits 0", () => {
    const result = shakedown("--version");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${SHAKEDOWN_VERSION}\n`);
  });

  it("exits with code 2 on a usage error", () => {
    const result = shakedown("--definitely-not-a-flag");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown option");
  });
});

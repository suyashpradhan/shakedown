import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SHAKEDOWN_VERSION } from "@shakedownhq/core";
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
const shakedownIn = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
  spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: "utf8", timeout: 30_000 });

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

  // End to end against the real Docker engine, with fake keys in a real .env.
  describe("doctor", () => {
    const dir = mkdtempSync(join(tmpdir(), "shakedown-bin-"));
    writeFileSync(
      join(dir, "shakedown.config.mjs"),
      'export default { models: [{ provider: "openrouter", id: "anthropic/claude-sonnet-5.5" }] };\n',
    );
    writeFileSync(join(dir, ".env"), "OPENROUTER_API_KEY=sk-or-fake-for-tests\n");
    // An empty value in the shell counts as unset, so the .env value is used.
    const env = { ...process.env, OPENROUTER_API_KEY: "", NO_COLOR: "1" };

    it("exits 0 and says ready when everything is in place", () => {
      const result = shakedownIn(dir, env, "doctor");
      expect(result.stdout).toContain("OPENROUTER_API_KEY is set (from .env)");
      // Images not built yet are warnings, not failures: CI has none built, a dev machine may.
      expect(result.stdout).toMatch(
        /^Ready(: all checks passed|, with \d+ warnings? above: nothing to fix first)\.$/m,
      );
      expect(result.status).toBe(0);
    });

    it("exits 3 when Docker is unreachable", () => {
      const result = shakedownIn(
        dir,
        { ...env, DOCKER_HOST: "unix:///nonexistent/docker.sock" },
        "doctor",
      );
      expect(result.stdout).toContain("✗ cannot reach the Docker engine");
      expect(result.status).toBe(3);
      rmSync(dir, { recursive: true, force: true });
    });
  });
});

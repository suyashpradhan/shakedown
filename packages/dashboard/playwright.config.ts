import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { writeOutput, writeShare } from "./e2e/output.js";

// The dashboard's smoke test (ADR 0055): the real `shakedown view` on a
// made-up output folder, driven in Chromium. What HTML rendering can't check:
// the server, CSP, keys, focus, fragments and the copy buttons.
//
// Run with `pnpm test:e2e` from the repository root (it builds first).

const PORT = 4810;
/** `shakedown view --share` on the same output's share bundle (ADR 0059). */
const SHARE_PORT = 4811;
const DEMO_PORT = 4812;
const BIN = fileURLToPath(new URL("../cli/dist/bin.js", import.meta.url));

// The config is loaded again in each worker. The main process makes a fresh
// temp folder and writes the output there; the workers inherit its path.
if (process.env.TEST_WORKER_INDEX === undefined) {
  const home = mkdtempSync(join(tmpdir(), "shakedown-e2e-"));
  process.env.SHAKEDOWN_E2E_HOME = home;
  writeOutput(join(home, ".shakedown"));
  writeShare(join(home, "share.json"));
  process.once("exit", () => rmSync(home, { recursive: true, force: true }));
}
/** The folder `view` runs in: its `.shakedown` is the made-up output. */
const HOME = process.env.SHAKEDOWN_E2E_HOME ?? "";

export default defineConfig({
  testDir: "e2e",
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: `node ${JSON.stringify(BIN)} demo --no-open --port ${DEMO_PORT}`,
      cwd: HOME,
      url: `http://127.0.0.1:${DEMO_PORT}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `node ${JSON.stringify(BIN)} view --no-open --port ${PORT}`,
      cwd: HOME,
      url: `http://127.0.0.1:${PORT}/api/reports`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `node ${JSON.stringify(BIN)} view --share share.json --no-open --port ${SHARE_PORT}`,
      cwd: HOME,
      url: `http://127.0.0.1:${SHARE_PORT}/bundle.json`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});

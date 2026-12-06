import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { writeOutput } from "./e2e/output.js";

// The dashboard's smoke test (ADR 0055): the real `shakedown view` on a
// made-up output folder, driven in Chromium. What HTML rendering can't check:
// the server, CSP, keys, focus, fragments and the copy buttons.
//
// Run with `pnpm test:e2e` from the repository root (it builds first).

const PORT = 4810;
/** The output folder `view` reads; `.shakedown` under a fixed temp folder. */
const HOME = join(tmpdir(), "shakedown-e2e");
const BIN = fileURLToPath(new URL("../cli/dist/bin.js", import.meta.url));

// The config is loaded again in each worker; only the main process writes.
if (process.env.TEST_WORKER_INDEX === undefined) writeOutput(join(HOME, ".shakedown"));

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
  webServer: {
    command: `node ${JSON.stringify(BIN)} view --no-open --port ${PORT}`,
    cwd: HOME,
    url: `http://127.0.0.1:${PORT}/api/reports`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCKER_LABEL_PREFIX } from "@shakedown-dev/runner";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfigOrDefaults } from "../config.js";
import { MODEL_PROVIDERS, readEnvFile, resolveSecrets } from "../secrets.js";
import { DEFAULT_AGENT_MODEL, runCheckSession } from "./session.js";

// All of `shakedown check`, for real and small: Open-Meteo's docs, Sonnet
// writing one task, its reference solution proved in the sandbox, then
// OpenCode with Haiku running it twice. Off by default: it costs money
// (capped at $1; it prints what it spent), needs the OpenRouter key and
// Docker, and takes a few minutes.
//
//   SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/check-session/session.live.test.ts
//
// The project folder is kept when SHAKEDOWN_LIVE_KEEP=1, to read check.json and the runs.

const LIVE = process.env.SHAKEDOWN_LIVE_TESTS === "1";

describe.skipIf(!LIVE)("runCheckSession against Open-Meteo, OpenRouter and Docker (live)", () => {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  const work = mkdtempSync(join(tmpdir(), "shakedown-check-live-"));

  afterAll(() => {
    if (process.env.SHAKEDOWN_LIVE_KEEP === "1") console.log(`kept ${work}`);
    else rmSync(work, { recursive: true, force: true });
  });

  it("writes a task, runs an agent on it twice, and counts the docs it read", async () => {
    const loaded = await loadConfigOrDefaults({
      cwd: work,
      defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
    });
    const secrets = resolveSecrets(loaded.config, process.env, readEnvFile(repoRoot));
    const modelKey = secrets.find((s) => s.secret.name === MODEL_PROVIDERS.openrouter.keyEnv);
    if (modelKey === undefined) throw new Error("no model key resolved");

    const { check } = await runCheckSession({
      startUrl: "https://open-meteo.com/en/docs",
      loaded,
      modelKey: modelKey.secret,
      secrets,
      budgetUsd: 1,
      models: loaded.config.models,
      repeats: 2,
      judge: false,
      analyze: true,
      fix: true,
      // Experiments multiply the runs; `shakedown verify` tests them on a real check.
      verify: false,
      count: 1,
      maxPages: 4,
      labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "check-live" },
    });
    console.log(
      JSON.stringify(
        { costUsd: check.costUsd, tasks: check.tasks, runs: check.runs, stop: check.stopReason },
        null,
        2,
      ),
    );

    expect(check.costUsd.total).toBeLessThan(1.5);
    if (check.tasksAccepted === 0) throw new Error("no task survived; read the generation record");
    expect(check.runs).toHaveLength(2);
    expect(check.tasks).toHaveLength(1);
  }, 1_800_000);
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCKER_LABEL_PREFIX } from "@shakedown-dev/runner";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfigOrDefaults } from "../config.js";
import { LlmGateway } from "../llm-gateway.js";
import { MODEL_PROVIDERS, readEnvFile, resolveSecrets } from "../secrets.js";
import { loadTask } from "../tasks.js";
import { runGeneration } from "./generation.js";
import { DEFAULT_GENERATOR_MODEL } from "./generator.js";

// All of `shakedown generate`, for real: Open-Meteo's docs, Sonnet writing two
// tasks, and each reference solution run in the sandbox against the real API.
// Off by default: it costs money (capped at $2; it prints what it spent),
// needs the OpenRouter key and Docker, and takes a few minutes.
//
//   SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/generate/generation.live.test.ts
//
// The project folder is kept when SHAKEDOWN_LIVE_KEEP=1, to read the tasks.

const LIVE = process.env.SHAKEDOWN_LIVE_TESTS === "1";

describe.skipIf(!LIVE)("runGeneration against Open-Meteo, OpenRouter and Docker (live)", () => {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  const work = mkdtempSync(join(tmpdir(), "shakedown-generation-live-"));

  afterAll(() => {
    if (process.env.SHAKEDOWN_LIVE_KEEP === "1") console.log(`kept ${work}`);
    else rmSync(work, { recursive: true, force: true });
  });

  it("writes only tasks whose reference solution passed in the sandbox", async () => {
    const loaded = await loadConfigOrDefaults({
      cwd: work,
      defaultModel: { provider: "openrouter", id: DEFAULT_GENERATOR_MODEL },
    });
    const secrets = resolveSecrets(loaded.config, process.env, readEnvFile(repoRoot));
    const modelKey = secrets.find((s) => s.secret.name === MODEL_PROVIDERS.openrouter.keyEnv);
    if (modelKey === undefined) throw new Error("no model key resolved");
    const llm = new LlmGateway({ apiKey: modelKey.secret, maxUsd: 2 });

    const { generation } = await runGeneration({
      startUrl: "https://open-meteo.com/en/docs",
      loaded,
      llm,
      keys: [],
      count: 2,
      maxPages: 4,
      labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "generation-live" },
    });
    const summary = generation.tasks.map((t) => ({
      task: t.taskId ?? t.title,
      status: t.status,
      repaired: t.repaired,
      problems: t.problems.slice(0, 3),
    }));
    console.log(`$${generation.costUsd.toFixed(4)}`, JSON.stringify(summary, null, 2));

    expect(generation.tasks).toHaveLength(2);
    expect(generation.costUsd).toBeLessThan(2.5);
    for (const task of generation.tasks.filter((t) => t.status === "accepted")) {
      expect(task.runIds.length).toBeGreaterThan(0);
      if (task.taskDir === undefined) throw new Error("accepted without a folder");
      const loadedTask = loadTask(task.taskDir);
      expect(loadedTask.manifest.docsPages.length).toBeGreaterThan(0);
    }
    expect(generation.tasks.some((t) => t.status === "accepted")).toBe(true);
  }, 1_200_000);
});

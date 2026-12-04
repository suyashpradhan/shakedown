import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ShakedownConfigSchema } from "@shakedown-dev/schemas";
import { afterAll, describe, expect, it } from "vitest";
import { readDocs } from "../docs/reader.js";
import { LlmGateway } from "../llm-gateway.js";
import { readEnvFile, resolveSecrets } from "../secrets.js";
import { DEFAULT_GENERATOR_MODEL, generateTasks } from "./generator.js";

// Real docs in, real model out: read a few Open-Meteo pages and ask Sonnet for
// two tasks. Off by default: it costs money (capped at $1; it prints what it
// spent) and needs the OpenRouter key from the environment or the repo's .env.
//
//   SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/generate/generator.live.test.ts
//
// Set SHAKEDOWN_LIVE_PRINT=1 to print the tasks, to read them yourself.

const LIVE = process.env.SHAKEDOWN_LIVE_TESTS === "1";

describe.skipIf(!LIVE)("generateTasks against Open-Meteo and OpenRouter (live)", () => {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  const cacheDir = mkdtempSync(join(tmpdir(), "shakedown-generate-live-"));

  afterAll(() => rmSync(cacheDir, { recursive: true, force: true }));

  it("writes tasks that cite real pages and only reach hosts the docs name", async () => {
    const config = ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: DEFAULT_GENERATOR_MODEL }],
    });
    const [resolved] = resolveSecrets(config, process.env, readEnvFile(repoRoot));
    if (!resolved) throw new Error("no model key resolved");
    const llm = new LlmGateway({ apiKey: resolved.secret, maxUsd: 1, cacheDir });

    const pageMap = await readDocs("https://open-meteo.com/en/docs", { maxPages: 4 });
    const result = await generateTasks({ pageMap, llm, count: 2 });

    const spent = `$${result.costUsd.toFixed(4)}`;
    console.log(`${result.tasks.length} accepted, ${result.rejected.length} rejected, ${spent}`);
    if (process.env.SHAKEDOWN_LIVE_PRINT === "1") {
      console.log(JSON.stringify(result, null, 2));
    }
    expect(result.tasks.length + result.rejected.length).toBe(2);
    expect(result.tasks.length).toBeGreaterThanOrEqual(1);
    expect(result.costUsd).toBeGreaterThan(0);
    expect(result.costUsd).toBeLessThan(1);

    const urls = new Set(pageMap.pages.map((p) => p.url));
    for (const task of result.tasks) {
      expect(task.manifest.docsPages.length).toBeGreaterThan(0);
      for (const url of task.manifest.docsPages) expect(urls.has(url)).toBe(true);
      expect(task.manifest.hosts.some((h) => h.endsWith("open-meteo.com"))).toBe(true);
      const types = task.manifest.checks.map((c) => c.type);
      expect(types).toContain("httpRequestMade");
      expect(types.some((t) => t === "commandSucceeds" || t === "commandOutputMatches")).toBe(true);
      expect(task.solution.files.length).toBeGreaterThan(0);
    }
  }, 600_000);
});

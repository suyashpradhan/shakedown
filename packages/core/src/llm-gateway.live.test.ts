import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ShakedownConfigSchema } from "@shakedown-dev/schemas";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { LlmGateway } from "./llm-gateway.js";
import { readEnvFile, resolveSecrets } from "./secrets.js";

// The gateway against the real OpenRouter, with the real key from the
// environment or the repo's .env. Off by default: it costs money (well under
// a cent) and needs a key, which CI doesn't have. Run it with
//
//   SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/llm-gateway.live.test.ts

const LIVE = process.env.SHAKEDOWN_LIVE_TESTS === "1";
const MODEL = "anthropic/claude-sonnet-5.5";

describe.skipIf(!LIVE)("LlmGateway against OpenRouter (live)", () => {
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const cacheDir = mkdtempSync(join(tmpdir(), "shakedown-llm-live-"));

  afterAll(() => rmSync(cacheDir, { recursive: true, force: true }));

  it("gets a structured answer with its cost, then serves it from the cache", async () => {
    const config = ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: MODEL }] });
    const [resolved] = resolveSecrets(config, process.env, readEnvFile(repoRoot));
    if (!resolved) throw new Error("no model key resolved");
    const llm = new LlmGateway({ apiKey: resolved.secret, maxUsd: 0.05, cacheDir });

    const request = {
      purpose: "live test",
      model: MODEL,
      system: "You classify HTTP status codes.",
      prompt: "Classify status 404.",
      schema: z.object({
        status: z.int(),
        family: z.enum(["1xx", "2xx", "3xx", "4xx", "5xx"]),
        meaning: z.string(),
      }),
      maxOutputTokens: 300,
    };

    const first = await llm.generateObject(request);
    expect(first.cached).toBe(false);
    expect(first.object.status).toBe(404);
    expect(first.object.family).toBe("4xx");
    expect(first.usage.inputTokens).toBeGreaterThan(0);
    expect(first.usage.costUsd).toBeGreaterThan(0);
    expect(first.usage.costUsd).toBeLessThan(0.05);

    const second = await llm.generateObject(request);
    expect(second.cached).toBe(true);
    expect(second.object).toEqual(first.object);
    expect(llm.spentUsd).toBe(first.usage.costUsd);
  }, 120_000);
});

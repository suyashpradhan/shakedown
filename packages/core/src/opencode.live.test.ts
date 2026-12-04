import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DOCKER_LABEL_PREFIX,
  makePlaceholder,
  type OpenCodeRunResult,
  RunEnvironment,
  runOpenCode,
} from "@shakedown-dev/runner";
import { ShakedownConfigSchema } from "@shakedown-dev/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readEnvFile, resolveSecrets } from "./secrets.js";

// A real OpenCode run against a real model, with the real key from the
// environment or the repo's .env. Off by default: it costs money (about
// $0.002 with Haiku) and needs a key, which CI doesn't have. Run it with
//
//   SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/opencode.live.test.ts

const LIVE = process.env.SHAKEDOWN_LIVE_TESTS === "1";
const MODEL = { provider: "openrouter", id: "anthropic/claude-haiku-5.5" } as const;
const PROMPT = "Create a file hello.txt containing the word hi, then print its contents with cat.";

describe.skipIf(!LIVE)("OpenCode against a real model (live)", () => {
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const work = mkdtempSync(join(tmpdir(), "shakedown-live-"));
  let real = "";
  let run: RunEnvironment;
  let result: OpenCodeRunResult;

  beforeAll(async () => {
    const config = ShakedownConfigSchema.parse({ models: [MODEL] });
    const [resolved] = resolveSecrets(config, process.env, readEnvFile(repoRoot));
    if (!resolved) throw new Error("no model key resolved");
    real = resolved.secret.reveal();
    const placeholder = makePlaceholder(real);
    run = await RunEnvironment.start({
      runId: `test-live-${process.pid}-${Date.now()}`,
      proxy: {
        allow: resolved.hosts.map((host) => ({ host, category: "llm" as const })),
        secrets: [
          { name: resolved.secret.name, placeholder, value: real, hosts: [...resolved.hosts] },
        ],
      },
      env: { [resolved.secret.name]: placeholder },
      labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "opencode-live" },
    });
    // A small cap: the provider reserves credit for the whole cap up front.
    result = await runOpenCode(run, {
      model: MODEL,
      prompt: PROMPT,
      timeoutMs: 180_000,
      maxOutputTokens: 4096,
    });
  }, 900_000);

  afterAll(async () => {
    await run?.close();
    rmSync(work, { recursive: true, force: true });
  });

  it("completes the task, and the trajectory shows how", async () => {
    expect(result.errors).toEqual([]);
    expect(result.exitReason).toBe("completed");
    expect(result.steps).toContainEqual(
      expect.objectContaining({ kind: "file_edit", path: "hello.txt", operation: "create" }),
    );
    expect(result.steps).toContainEqual(expect.objectContaining({ kind: "shell", exitCode: 0 }));
    expect(result.usage.modelCalls).toBeGreaterThan(0);
    expect(result.usage.costUsd).toBeGreaterThan(0);
    expect(result.usage.costUsd).toBeLessThan(0.05);
    const file = await run.exec(["cat", "hello.txt"], { timeoutMs: 10_000 });
    expect(file.stdout.trim()).toBe("hi");
  });

  it("leaves the real key out of everything it produced", async () => {
    const records = join(work, "http.jsonl");
    await run.copyRecords(records);
    for (const text of [result.rawEvents, result.stderr, readFileSync(records, "utf8")]) {
      expect(text.includes(real)).toBe(false);
    }
    expect(JSON.stringify(result.steps).includes(real)).toBe(false);
  });
});

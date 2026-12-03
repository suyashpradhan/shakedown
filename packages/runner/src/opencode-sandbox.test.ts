import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpExchangeSchema, TrajectoryStepSchema } from "@shakedown-dev/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import { DEFAULT_MAX_OUTPUT_TOKENS, type OpenCodeRunResult, runOpenCode } from "./opencode.js";
import { RunEnvironment } from "./run-environment.js";

// The real OpenCode in the real sandbox, offline. OpenCode's config points
// the openrouter provider at api.example.test, which the proxy allows but
// which doesn't exist: the proxy records the model request, then answers 502.
// That shows exactly what OpenCode sends and to whom, with no key and no cost.
//
// OpenCode retries a 502 several times with backoff, so this takes about a
// minute. The live test in @shakedown-dev/core covers a real model.

const PROMPT = '-starts with a dash, has "quotes"\nand a second line';
const MODEL = { provider: "openrouter", id: "anthropic/claude-haiku-5.5" };
const work = mkdtempSync(join(tmpdir(), "shakedown-opencode-"));

let run: RunEnvironment;
let result: OpenCodeRunResult;

beforeAll(async () => {
  run = await RunEnvironment.start({
    runId: `test-opencode-${process.pid}-${Date.now()}`,
    proxy: { allow: [{ host: "api.example.test", category: "target" }], secrets: [] },
    env: {
      OPENROUTER_API_KEY: "not-a-key",
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        provider: { openrouter: { options: { baseURL: "https://api.example.test/v1" } } },
      }),
    },
    labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "opencode" },
  });
  result = await runOpenCode(run, { model: MODEL, prompt: PROMPT, timeoutMs: 240_000 });
}, 900_000);

afterAll(async () => {
  await run?.close();
  rmSync(work, { recursive: true, force: true });
});

describe("OpenCode in the sandbox (offline)", () => {
  it("reports the provider's failure as an infrastructure error, as valid steps", () => {
    expect(result.exitReason).toBe("infra_error");
    expect(result.errors).toEqual(["APIError (502): Bad Gateway"]);
    expect(result.unrecognized).toBe(0);
    for (const step of result.steps) TrajectoryStepSchema.parse(step);
    expect(result.steps.map((s) => s.kind)).toEqual(["message", "error"]);
  });

  it("sends the exact prompt, the chosen model and the output cap, and contacts nothing else", async () => {
    const file = join(work, "http.jsonl");
    await run.copyRecords(file);
    const records = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => HttpExchangeSchema.parse(JSON.parse(line)));

    // No model catalogue, npm registry or title model: only the provider.
    expect(new Set(records.map((r) => r.request.host))).toEqual(new Set(["api.example.test"]));

    const first = records[0];
    expect(first?.request.url).toBe("https://api.example.test/v1/chat/completions");
    expect(first?.request.body?.truncated).toBe(false);
    const body = JSON.parse(first?.request.body?.text ?? "{}") as {
      model: string;
      max_tokens: number;
      messages: Array<{ role: string; content: Array<{ text?: string }> }>;
    };
    expect(body.model).toBe(MODEL.id);
    expect(body.max_tokens).toBe(DEFAULT_MAX_OUTPUT_TOKENS);
    const user = body.messages.filter((m) => m.role === "user").at(-1);
    expect(user?.content[0]?.text).toBe(PROMPT);
  });
});

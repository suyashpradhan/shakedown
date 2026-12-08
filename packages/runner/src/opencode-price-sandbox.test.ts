import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import { type OpenCodeModel, type OpenCodeRunResult, runOpenCode } from "./opencode.js";
import { RunEnvironment } from "./run-environment.js";

// The real OpenCode in the real sandbox, on a model it doesn't know, declared
// the way Shakedown declares any non-OpenRouter model (ADR 0070): an
// OpenAI-compatible provider entry with the config's price. A fake model
// server inside the sandbox answers once with 1M tokens in and 0.5M out, so
// at $0.40 and $1.60 per million the step costs exactly $1.20. That's the
// cost the run's spend limit adds up, with no provider reporting it.

const FAKE_MODEL = `
const http = require("node:http");
const fs = require("node:fs");
http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    fs.appendFileSync("/tmp/model-requests.jsonl", JSON.stringify({ url: req.url, auth: req.headers.authorization }) + "\\n");
    const j = JSON.parse(body || "{}");
    const usage = { prompt_tokens: 1000000, completion_tokens: 500000, total_tokens: 1500000 };
    const chunk = (d) => res.write("data: " + JSON.stringify(d) + "\\n\\n");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const base = { id: "x", object: "chat.completion.chunk", created: 1, model: j.model };
    chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null }] });
    chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    chunk({ ...base, choices: [], usage });
    res.end("data: [DONE]\\n\\n");
  });
}).listen(8099, "127.0.0.1", () => fs.writeFileSync("/tmp/model-ready", ""));
`;

const MODEL: OpenCodeModel = {
  provider: "shakedown",
  id: "priced-model",
  providerConfig: {
    npm: "@ai-sdk/openai-compatible",
    name: "custom",
    options: { baseURL: "http://127.0.0.1:8099/v1", apiKey: "{env:GATEWAY_KEY}" },
    models: {
      "priced-model": { name: "priced-model", tool_call: true, cost: { input: 0.4, output: 1.6 } },
    },
  },
};

let run: RunEnvironment;
let withinLimit: OpenCodeRunResult;
let overLimit: OpenCodeRunResult;

beforeAll(async () => {
  run = await RunEnvironment.start({
    runId: `test-opencode-price-${process.pid}-${Date.now()}`,
    proxy: { allow: [{ host: "api.example.test", category: "target" }], secrets: [] },
    env: { GATEWAY_KEY: "placeholder-key" },
    labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "opencode-price" },
  });
  await run.exec(["sh", "-c", "cat > /tmp/fake-model.js"], {
    input: FAKE_MODEL,
    timeoutMs: 10_000,
  });
  await run.exec(["sh", "-c", "nohup node /tmp/fake-model.js >/tmp/fake-model.log 2>&1 &"], {
    timeoutMs: 10_000,
  });
  const ready = await run.exec(
    [
      "sh",
      "-c",
      "for i in $(seq 100); do [ -f /tmp/model-ready ] && exit 0; sleep 0.1; done; exit 1",
    ],
    { timeoutMs: 20_000 },
  );
  expect(ready.exitCode).toBe(0);
  withinLimit = await runOpenCode(run, {
    model: MODEL,
    prompt: "hi",
    timeoutMs: 120_000,
    maxUsd: 5,
  });
  overLimit = await runOpenCode(run, { model: MODEL, prompt: "hi", timeoutMs: 120_000, maxUsd: 1 });
}, 600_000);

afterAll(async () => {
  await run?.close();
});

describe("OpenCode on a declared, priced model (offline)", () => {
  it("costs the step from the declared price", () => {
    expect(withinLimit.exitReason).toBe("completed");
    expect(withinLimit.usage.costUsd).toBeCloseTo(1.2, 10);
  });

  it("is stopped by the run's spend limit, which adds up those costs", () => {
    expect(overLimit.usage.costUsd).toBeCloseTo(1.2, 10);
    expect(overLimit.stopReason).toMatch(/spend limit/);
  });

  it("calls the declared address with the key from the sandbox's environment", async () => {
    const log = await run.exec(["cat", "/tmp/model-requests.jsonl"], { timeoutMs: 10_000 });
    const requests = log.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { url: string; auth: string });
    expect(requests.length).toBeGreaterThanOrEqual(2);
    for (const r of requests) {
      expect(r).toEqual({ url: "/v1/chat/completions", auth: "Bearer placeholder-key" });
    }
  });
});

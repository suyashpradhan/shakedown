import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import { type OpenCodeModel, type OpenCodeRunResult, runOpenCode } from "./opencode.js";
import { RunEnvironment } from "./run-environment.js";

// The real OpenCode in the real sandbox, on a model served from the user's
// machine the way Ollama serves one (ADR 0071): OpenAI's chat completions at
// localhost:<port>/v1, no key, free. A fake server on this machine stands in
// for Ollama, so the test runs offline and without a model download. The
// provider entry is the one Shakedown writes for an `ollama` model, at the
// fake server's port.

const LISTEN_ON = process.platform === "linux" ? "0.0.0.0" : "127.0.0.1";

const requests: Array<{ url: string; host: string | undefined; auth: string | undefined }> = [];
let server: Server;
let port: number;
let run: RunEnvironment;
let result: OpenCodeRunResult;

function fakeOllama(): Server {
  return createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      requests.push({
        url: req.url ?? "",
        host: req.headers.host,
        auth: req.headers.authorization,
      });
      const model = (JSON.parse(body || "{}") as { model?: string }).model;
      const base = { id: "x", object: "chat.completion.chunk", created: 1, model };
      const chunk = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      chunk({
        ...base,
        choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null }],
      });
      chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      chunk({
        ...base,
        choices: [],
        usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
      });
      res.end("data: [DONE]\n\n");
    });
  });
}

beforeAll(async () => {
  server = fakeOllama();
  await new Promise<void>((resolve) => server.listen(0, LISTEN_ON, resolve));
  port = (server.address() as AddressInfo).port;
  const model: OpenCodeModel = {
    provider: "shakedown",
    id: "qwen3-coder",
    providerConfig: {
      npm: "@ai-sdk/openai-compatible",
      name: "ollama",
      options: { baseURL: `http://localhost:${port}/v1` },
      models: {
        "qwen3-coder": { name: "qwen3-coder", tool_call: true, cost: { input: 0, output: 0 } },
      },
    },
  };
  run = await RunEnvironment.start({
    runId: `test-local-model-${process.pid}-${Date.now()}`,
    proxy: { allow: [{ host: "localhost", ports: [port], category: "llm" }], secrets: [] },
    labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "local-model" },
  });
  result = await runOpenCode(run, { model, prompt: "hi", timeoutMs: 120_000, maxUsd: 1 });
}, 600_000);

afterAll(async () => {
  await run?.close();
  await new Promise((resolve) => server?.close(resolve));
});

describe("OpenCode on a model served from this machine (offline)", () => {
  it("completes, at no cost", () => {
    expect(result.exitReason).toBe("completed");
    expect(result.usage.costUsd).toBe(0);
  });

  it("calls the model at localhost:<port>, with no key", () => {
    expect(requests.length).toBeGreaterThanOrEqual(1);
    for (const r of requests) {
      expect(r).toEqual({
        url: "/v1/chat/completions",
        host: `localhost:${port}`,
        auth: undefined,
      });
    }
  });
});

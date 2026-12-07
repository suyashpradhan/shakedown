import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ModelPrice, ShakedownError } from "@shakedownhq/schemas";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { type LlmConnection, LlmGateway, type StructuredRequest } from "./llm-gateway.js";
import { Secret } from "./secrets.js";

// The gateway on the two wire formats every non-OpenRouter provider speaks
// (ADR 0070), against a local server that answers like OpenAI's chat
// completions and Anthropic's Messages API. The real AI SDK add-ons run
// unchanged. Neither format reports cost: it comes from the config's price.

const KEY = "sk-fake_provider_key_for_gateway_tests_0042";
const Answer = z.object({ city: z.string(), pm25: z.number() });
const ANSWER = { city: "Delhi", pm25: 87.5 };
const PRICE = { inputPerMTok: 3, outputPerMTok: 15 };

interface Received {
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

let server: Server;
let origin: string;
let received: Received[] = [];
let status = 200;
const dirs: string[] = [];

/** One answer in OpenAI's format: 1,000 tokens in, 200 out. */
function openAiReply(body: Record<string, unknown>) {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1,
    model: body.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: JSON.stringify(ANSWER) },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 },
  };
}

/** One answer in Anthropic's format, through the tool the add-on asked for when it asked for one. */
function anthropicReply(body: Record<string, unknown>) {
  const tools = body.tools as Array<{ name: string }> | undefined;
  const content =
    tools !== undefined && tools.length > 0
      ? [{ type: "tool_use", id: "toolu_1", name: tools[0]?.name, input: ANSWER }]
      : [{ type: "text", text: JSON.stringify(ANSWER) }];
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: body.model,
    content,
    stop_reason: tools !== undefined && tools.length > 0 ? "tool_use" : "end_turn",
    usage: { input_tokens: 1000, output_tokens: 200 },
  };
}

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const got = {
      path: request.url ?? "",
      headers: request.headers,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
    };
    received.push(got);
    response.writeHead(status, { "content-type": "application/json" });
    if (status !== 200) {
      response.end(JSON.stringify({ error: { message: `refused with ${KEY.slice(0, 6)}…` } }));
    } else {
      response.end(
        JSON.stringify(
          got.path.endsWith("/messages") ? anthropicReply(got.body) : openAiReply(got.body),
        ),
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

afterEach(() => {
  received = [];
  status = 200;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function connection(wire: "openai" | "anthropic", price: ModelPrice = PRICE): LlmConnection {
  return {
    provider: wire === "openai" ? "openai" : "anthropic",
    wire,
    baseURL: `${origin}/v1`,
    price,
  };
}

function gateway(
  conn: LlmConnection,
  options: { maxUsd?: number; cacheDir?: string; key?: boolean } = {},
) {
  return new LlmGateway({
    connection: conn,
    ...(options.key === false ? {} : { apiKey: new Secret("PROVIDER_KEY", KEY) }),
    maxUsd: options.maxUsd ?? 1,
    maxRetries: 0,
    ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
  });
}

function request(overrides: Partial<StructuredRequest<z.infer<typeof Answer>>> = {}) {
  return {
    purpose: "test",
    model: "model-x",
    system: "You answer in JSON.",
    prompt: "What is the PM2.5 in Delhi?",
    schema: Answer,
    maxOutputTokens: 500,
    ...overrides,
  };
}

const expectedCost = (1000 * 3 + 200 * 15) / 1e6; // $0.006

describe("LlmGateway on OpenAI's format", () => {
  it("calls chat completions with the key and the schema, and costs tokens × price", async () => {
    const llm = gateway(connection("openai"));
    const result = await llm.generateObject(request());
    expect(result.object).toEqual(ANSWER);
    expect(result.usage).toEqual({ inputTokens: 1000, outputTokens: 200, costUsd: expectedCost });
    expect(llm.spentUsd).toBe(expectedCost);
    const [sent] = received;
    expect(sent?.path).toBe("/v1/chat/completions");
    expect(sent?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent?.body).toMatchObject({
      model: "model-x",
      max_tokens: 500,
      response_format: { type: "json_schema", json_schema: { name: "answer", strict: true } },
    });
    // OpenRouter's usage flag means nothing elsewhere.
    expect(sent?.body.usage).toBeUndefined();
  });

  it("sends no key to a server that needs none, and a free model costs nothing", async () => {
    const llm = gateway(connection("openai", "free"), { key: false });
    expect((await llm.generateObject(request())).usage.costUsd).toBe(0);
    expect(received[0]?.headers.authorization).toBeUndefined();
  });
});

describe("LlmGateway on Anthropic's format", () => {
  it("calls Messages with the key in x-api-key, and costs tokens × price", async () => {
    const llm = gateway(connection("anthropic"));
    const result = await llm.generateObject(request());
    expect(result.object).toEqual(ANSWER);
    expect(result.usage.costUsd).toBeCloseTo(expectedCost, 12);
    const [sent] = received;
    expect(sent?.path).toBe("/v1/messages");
    expect(sent?.headers["x-api-key"]).toBe(KEY);
    expect(sent?.body).toMatchObject({ model: "model-x", max_tokens: 500 });
  });
});

describe("LlmGateway spend limit and cache, from the price", () => {
  it("refuses the next call once priced calls reach the limit", async () => {
    const llm = gateway(connection("openai"), { maxUsd: 0.01 });
    await llm.generateObject(request({ prompt: "one" }));
    await llm.generateObject(request({ prompt: "two" }));
    const error = await llm.generateObject(request({ prompt: "three" })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ShakedownError);
    expect((error as ShakedownError).code).toBe("BUDGET_EXCEEDED");
    expect(received).toHaveLength(2);
  });

  it("keeps answers from different servers apart in the cache", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shakedown-llm-providers-"));
    dirs.push(dir);
    await gateway(connection("openai"), { cacheDir: dir }).generateObject(request());
    await gateway(connection("anthropic"), { cacheDir: dir }).generateObject(request());
    expect(received).toHaveLength(2);
    expect(readdirSync(dir)).toHaveLength(2);
    const again = await gateway(connection("anthropic"), { cacheDir: dir }).generateObject(
      request(),
    );
    expect(again.cached).toBe(true);
    expect(received).toHaveLength(2);
  });
});

describe("LlmGateway errors on other providers", () => {
  it("name the key to check by status code, not OpenRouter, and never hold the key", async () => {
    status = 401;
    const error = (await gateway(connection("openai"))
      .generateObject(request())
      .catch((e: unknown) => e)) as ShakedownError;
    expect(error.code).toBe("LLM_FAILED");
    expect(error.hint).toBe("Check PROVIDER_KEY: openai didn't accept it.");
    expect(`${error.message} ${error.hint}`).not.toContain(KEY);
    expect(`${error.message} ${error.hint}`).not.toContain("OpenRouter");
  });

  it("say which address and model to check on a 404", async () => {
    status = 404;
    const error = (await gateway(connection("anthropic"))
      .generateObject(request())
      .catch((e: unknown) => e)) as ShakedownError;
    expect(error.hint).toBe(`Check the model id and baseURL: ${origin}/v1 has no model model-x.`);
  });

  it("ask for a key when a keyless server wants one", async () => {
    status = 401;
    const error = (await gateway(connection("openai"), { key: false })
      .generateObject(request())
      .catch((e: unknown) => e)) as ShakedownError;
    expect(error.hint).toBe(`${origin}/v1 wants a key: set keyEnv on the model.`);
  });
});

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShakedownError } from "@shakedownhq/schemas";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { LlmGateway, type LlmGatewayOptions, type StructuredRequest } from "./llm-gateway.js";
import { Secret } from "./secrets.js";

// The gateway against a local server that answers like OpenRouter's chat
// completions endpoint. The real OpenRouter provider and the real AI SDK run
// unchanged; only the host differs. Each test sets how the server replies.

const KEY = "sk-or-v1-fake_key_for_gateway_tests_0007";

const Answer = z.object({ city: z.string(), pm25: z.number() });
type Answer = z.infer<typeof Answer>;

interface Received {
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}

type Reply = { status: number; body: unknown };

let server: Server;
let baseURL: string;
let received: Received[] = [];
let replies: Array<(request: Received) => Reply | Promise<Reply>> = [];

/** A successful completion whose content is `content`, costing `cost` (left out if null). */
function completion(content: string, cost: number | null = 0.0012): Reply {
  return {
    status: 200,
    body: {
      id: "gen-test",
      model: "anthropic/claude-sonnet-5.5",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 120,
        completion_tokens: 30,
        total_tokens: 150,
        ...(cost !== null ? { cost } : {}),
      },
    },
  };
}

const goodAnswer = () => completion(JSON.stringify({ city: "Delhi", pm25: 87.5 }));

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const got: Received = {
      path: request.url ?? "",
      authorization: request.headers.authorization,
      body: JSON.parse(await readBody(request)) as Record<string, unknown>,
    };
    received.push(got);
    const next = replies.shift();
    const reply = next
      ? await next(got)
      : { status: 500, body: { error: { message: "no reply set" } } };
    response.writeHead(reply.status, { "content-type": "application/json" });
    response.end(JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const dirs: string[] = [];
afterEach(() => {
  received = [];
  replies = [];
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function cacheDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "shakedown-llm-cache-"));
  dirs.push(dir);
  return dir;
}

function gateway(options: Partial<LlmGatewayOptions> = {}): LlmGateway {
  return new LlmGateway({
    apiKey: new Secret("OPENROUTER_API_KEY", KEY),
    maxUsd: 1,
    baseURL,
    maxRetries: 0,
    ...options,
  });
}

function request(overrides: Partial<StructuredRequest<Answer>> = {}): StructuredRequest<Answer> {
  return {
    purpose: "test",
    model: "anthropic/claude-sonnet-5.5",
    system: "You answer in JSON.",
    prompt: "What is the PM2.5 in Delhi?",
    schema: Answer,
    maxOutputTokens: 500,
    ...overrides,
  };
}

async function failure(promise: Promise<unknown>): Promise<ShakedownError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ShakedownError);
  return error as ShakedownError;
}

describe("LlmGateway", () => {
  it("returns the parsed answer, its tokens and its reported cost", async () => {
    replies.push(goodAnswer);
    const llm = gateway();
    const result = await llm.generateObject(request());
    expect(result).toEqual({
      object: { city: "Delhi", pm25: 87.5 },
      usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.0012 },
      cached: false,
    });
    expect(llm.spentUsd).toBe(0.0012);
  });

  it("sends the key, the schema, usage accounting and the settings OpenRouter needs", async () => {
    replies.push(goodAnswer);
    await gateway().generateObject(request({ schemaName: "air_quality" }));
    const [sent] = received;
    expect(sent?.path).toBe("/api/v1/chat/completions");
    expect(sent?.authorization).toBe(`Bearer ${KEY}`);
    expect(sent?.body).toMatchObject({
      model: "anthropic/claude-sonnet-5.5",
      max_tokens: 500,
      temperature: 0,
      usage: { include: true },
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "air_quality",
          strict: true,
          schema: { type: "object", required: ["city", "pm25"], additionalProperties: false },
        },
      },
      messages: [
        { role: "system", content: [{ type: "text", text: "You answer in JSON." }] },
        { role: "user", content: "What is the PM2.5 in Delhi?" },
      ],
    });
  });

  describe("cache", () => {
    it("answers a repeated request from the cache, at no cost", async () => {
      replies.push(goodAnswer);
      const dir = cacheDir();
      await gateway({ cacheDir: dir }).generateObject(request());

      const second = gateway({ cacheDir: dir });
      const result = await second.generateObject(request());
      expect(result.cached).toBe(true);
      expect(result.object).toEqual({ city: "Delhi", pm25: 87.5 });
      expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 30, costUsd: 0 });
      expect(second.spentUsd).toBe(0);
      expect(received).toHaveLength(1);
    });

    it.each([
      ["prompt", { prompt: "And in Mumbai?" }],
      ["system", { system: "Be brief." }],
      ["model", { model: "anthropic/claude-haiku-5.5" }],
      ["maxOutputTokens", { maxOutputTokens: 501 }],
      ["temperature", { temperature: 0.5 }],
      ["schema", { schema: Answer.extend({ note: z.string().nullable() }) as z.ZodType<Answer> }],
      ["schema description", { schema: Answer.describe("Air quality") }],
    ] satisfies Array<[string, Partial<StructuredRequest<Answer>>]>)(
      "makes a new call when the %s changes",
      async (_name, change) => {
        const dir = cacheDir();
        replies.push(goodAnswer);
        await gateway({ cacheDir: dir }).generateObject(request());
        replies.push(() => completion(JSON.stringify({ city: "Delhi", pm25: 87.5, note: null })));
        const result = await gateway({ cacheDir: dir }).generateObject(request(change));
        expect(result.cached).toBe(false);
        expect(received).toHaveLength(2);
      },
    );

    it("calls again when a saved answer is damaged or no longer fits the schema", async () => {
      const dir = cacheDir();
      replies.push(goodAnswer);
      await gateway({ cacheDir: dir }).generateObject(request());
      const [file] = readdirSync(dir);
      if (file === undefined) throw new Error("nothing cached");
      const path = join(dir, file);

      writeFileSync(path, "{ half a file");
      replies.push(goodAnswer);
      expect((await gateway({ cacheDir: dir }).generateObject(request())).cached).toBe(false);

      const entry = JSON.parse(readFileSync(path, "utf8")) as { object: unknown };
      entry.object = { city: "Delhi", pm25: "high" };
      writeFileSync(path, JSON.stringify(entry));
      replies.push(goodAnswer);
      expect((await gateway({ cacheDir: dir }).generateObject(request())).cached).toBe(false);
      expect(received).toHaveLength(3);
    });

    it("never writes the key to the cache, even if the model repeats it", async () => {
      const dir = cacheDir();
      replies.push(() => completion(JSON.stringify({ city: KEY, pm25: 1 })));
      const error = await failure(gateway({ cacheDir: dir }).generateObject(request()));
      expect(error.code).toBe("INTERNAL");
      expect(error.message).toContain("OPENROUTER_API_KEY");
      expect(error.message).not.toContain(KEY);
      expect(readdirSync(dir)).toEqual([]);
    });
  });

  describe("spend limit", () => {
    it("refuses calls once the reported cost reaches the limit, without calling", async () => {
      const llm = gateway({ maxUsd: 0.002 });
      replies.push(() => completion(JSON.stringify({ city: "A", pm25: 1 }), 0.0015));
      replies.push(() => completion(JSON.stringify({ city: "B", pm25: 2 }), 0.0015));
      await llm.generateObject(request({ prompt: "a" }));
      await llm.generateObject(request({ prompt: "b" }));
      expect(llm.spentUsd).toBeCloseTo(0.003);

      const error = await failure(llm.generateObject(request({ prompt: "c" })));
      expect(error.code).toBe("BUDGET_EXCEEDED");
      expect(error.category).toBe("config");
      expect(error.message).toContain("$0.0030");
      expect(received).toHaveLength(2);
    });

    it("doesn't let calls in flight together pass the limit more than one call would (ADR 0082)", async () => {
      // Each call costs 0.0015 on a 0.002 limit. One at a time, the second
      // call starts (0.0015 < 0.002) and the third is refused. Started
      // together, all five used to pass the check before any had cost anything.
      const llm = gateway({ maxUsd: 0.002 });
      for (const city of ["A", "B", "C", "D", "E"]) {
        replies.push(() => completion(JSON.stringify({ city, pm25: 1 }), 0.0015));
      }
      const results = await Promise.allSettled(
        ["a", "b", "c", "d", "e"].map((prompt) => llm.generateObject(request({ prompt }))),
      );
      expect(received).toHaveLength(2);
      expect(llm.spentUsd).toBeCloseTo(0.003);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
      const refused = results.filter((r) => r.status === "rejected");
      expect(refused).toHaveLength(3);
      for (const r of refused) {
        const error = (r as PromiseRejectedResult).reason as ShakedownError;
        expect(error.code).toBe("BUDGET_EXCEEDED");
        // The whole spend, not what had arrived when the check ran.
        expect(error.message).toContain("$0.0030");
      }
    });

    it("still runs calls together when the limit has room for them", async () => {
      const llm = gateway({ maxUsd: 1 });
      replies.push(goodAnswer);
      await llm.generateObject(request({ prompt: "learn the price" }));
      // The server answers none of the next three until all three have arrived,
      // so this only finishes if they're in flight at the same time.
      let release!: () => void;
      const allIn = new Promise<void>((resolve) => {
        release = resolve;
      });
      for (let i = 0; i < 3; i++) {
        replies.push(async () => {
          if (received.length === 4) release();
          await allIn;
          return goodAnswer();
        });
      }
      await Promise.all(["x", "y", "z"].map((prompt) => llm.generateObject(request({ prompt }))));
      expect(received).toHaveLength(4);
    });

    it("still answers from the cache once the limit is reached", async () => {
      const dir = cacheDir();
      const llm = gateway({ maxUsd: 0.001, cacheDir: dir });
      replies.push(goodAnswer);
      await llm.generateObject(request());
      expect(llm.spentUsd).toBeGreaterThanOrEqual(llm.maxUsd);
      expect((await llm.generateObject(request())).cached).toBe(true);
    });

    it("is an error when OpenRouter doesn't report the cost", async () => {
      replies.push(() => completion(JSON.stringify({ city: "Delhi", pm25: 1 }), null));
      const error = await failure(gateway().generateObject(request()));
      expect(error.code).toBe("LLM_FAILED");
      expect(error.message).toContain("didn't report what the call");
    });

    it("rejects a limit that isn't positive", () => {
      expect(() => gateway({ maxUsd: 0 })).toThrow(/must be positive/);
      expect(() => gateway({ maxUsd: Number.NaN })).toThrow(/must be positive/);
    });
  });

  describe("errors", () => {
    it("reports an answer that doesn't fit the schema", async () => {
      replies.push(() => completion(JSON.stringify({ city: "Delhi" })));
      const error = await failure(gateway().generateObject(request({ purpose: "judge" })));
      expect(error.code).toBe("LLM_FAILED");
      expect(error.message).toMatch(
        /^judge: calling anthropic\/claude-sonnet-5\.5: the answer didn't match/,
      );
    });

    it("reports an answer that isn't JSON at all", async () => {
      replies.push(() => completion("Sure! PM2.5 is high."));
      const error = await failure(gateway().generateObject(request()));
      expect(error.code).toBe("LLM_FAILED");
    });

    it.each([
      [401, "OPENROUTER_API_KEY"],
      [402, "out of credits"],
      [404, "doesn't know"],
      [503, "status.openrouter.ai"],
    ])("turns HTTP %i into LLM_FAILED with a hint", async (status, hint) => {
      replies.push(() => ({ status, body: { error: { message: "nope", code: status } } }));
      const error = await failure(gateway().generateObject(request()));
      expect(error.code).toBe("LLM_FAILED");
      expect(error.category).toBe("environment");
      expect(error.message).toContain(`(${status})`);
      expect(error.hint).toContain(hint);
    });

    it("keeps the key out of errors, even when the server echoes it", async () => {
      replies.push((got) => ({
        status: 401,
        body: { error: { message: `invalid key: ${got.authorization}`, code: 401 } },
      }));
      const error = await failure(gateway().generateObject(request()));
      expect(error.message).toContain("[secret OPENROUTER_API_KEY]");
      expect(error.message).not.toContain(KEY);
      expect(JSON.stringify(error)).not.toContain(KEY);
      expect(String(error.cause ?? "")).not.toContain(KEY);
    });

    it("retries a server error, then succeeds", async () => {
      replies.push(() => ({ status: 503, body: { error: { message: "busy", code: 503 } } }));
      replies.push(goodAnswer);
      const result = await gateway({ maxRetries: 1 }).generateObject(request());
      expect(result.object.city).toBe("Delhi");
      expect(received).toHaveLength(2);
    });

    it("says how many tries it made when retries run out", async () => {
      replies.push(() => ({ status: 503, body: { error: { message: "busy", code: 503 } } }));
      replies.push(() => ({ status: 503, body: { error: { message: "busy", code: 503 } } }));
      const error = await failure(gateway({ maxRetries: 1 }).generateObject(request()));
      expect(error.message).toContain("(503) (after 2 tries)");
    });

    it("reports an unreachable server", async () => {
      const error = await failure(
        gateway({ baseURL: "http://127.0.0.1:1/api/v1" }).generateObject(request()),
      );
      expect(error.code).toBe("LLM_FAILED");
    });
  });
});

describe("LlmGateway with an AbortSignal", () => {
  it("refuses a call once aborted, without sending it", async () => {
    const error = await failure(gateway({ signal: AbortSignal.abort() }).generateObject(request()));
    expect(error.code).toBe("ABORTED");
    expect(received).toHaveLength(0);
  });

  it("cancels a call in flight", async () => {
    const controller = new AbortController();
    replies.push(() => {
      controller.abort();
      return goodAnswer();
    });
    const llm = gateway({ signal: controller.signal });
    const error = await failure(llm.generateObject(request()));
    expect(error.code).toBe("ABORTED");
    expect(llm.spentUsd).toBe(0);
  });
});

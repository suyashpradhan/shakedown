import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { LlmGateway } from "../llm-gateway.js";
import { Secret } from "../secrets.js";

// A local server that answers like OpenRouter's chat completions endpoint, so
// tests run the real gateway and provider without a model. A test scripts the
// model with `answer`: the reply is chosen from the schema name the request
// asks for ("task_plan" or "task") and the prompt it carries. Each reply
// costs $0.01.

export interface FakeRequest {
  schema: string;
  system: string;
  prompt: string;
}
export type FakeAnswer = { json: unknown } | { status: number };

export interface FakeOpenRouter {
  baseURL: string;
  requests: FakeRequest[];
  answer: (request: FakeRequest) => FakeAnswer;
  /** A gateway pointed at this server. */
  llm: (maxUsd?: number) => LlmGateway;
  close: () => Promise<void>;
}

export const COST_PER_CALL = 0.01;

export async function startFakeOpenRouter(): Promise<FakeOpenRouter> {
  const fake: FakeOpenRouter = {
    baseURL: "",
    requests: [],
    answer: () => ({ status: 500 }),
    llm: (maxUsd = 5) =>
      new LlmGateway({
        apiKey: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
        maxUsd,
        baseURL: fake.baseURL,
        maxRetries: 0,
      }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      response_format: { json_schema: { name: string } };
      messages: Array<{ role: string; content: string | Array<{ text: string }> }>;
    };
    const text = (role: string) => {
      const content = body.messages.find((m) => m.role === role)?.content ?? "";
      return typeof content === "string" ? content : content.map((part) => part.text).join("");
    };
    const request = {
      schema: body.response_format.json_schema.name,
      system: text("system"),
      prompt: text("user"),
    };
    fake.requests.push(request);
    const reply = fake.answer(request);
    if ("status" in reply) {
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "upstream failed", code: reply.status } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "gen",
        model: "m",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify(reply.json) },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 500,
          total_tokens: 1500,
          cost: COST_PER_CALL,
        },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  return fake;
}

/** The task title in a task-writing prompt. */
export const titleOf = (prompt: string) => /^Title: (.+)$/m.exec(prompt)?.[1] ?? "";

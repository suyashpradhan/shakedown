import { describe, expect, it } from "vitest";
import { ShakedownConfigSchema } from "./index.js";

const models = [{ provider: "openrouter", id: "anthropic/claude-sonnet-5.5" }];

describe("ShakedownConfigSchema", () => {
  it("fills nested defaults when the whole budget block is omitted", () => {
    expect(ShakedownConfigSchema.parse({ models }).budget).toEqual({
      maxUsdPerRun: 2,
      maxUsdTotal: 10,
    });
  });

  it("fills the other budget field when only one is given", () => {
    expect(ShakedownConfigSchema.parse({ models, budget: { maxUsdTotal: 50 } }).budget).toEqual({
      maxUsdPerRun: 2,
      maxUsdTotal: 50,
    });
  });

  it("requires at least one model: there is no sensible default to spend money on", () => {
    expect(ShakedownConfigSchema.safeParse({}).success).toBe(false);
  });

  it.each([
    ["an unknown provider", { models: [{ provider: "openai", id: "x" }] }],
    ["an unknown agent", { models, agents: ["cursor"] }],
    [
      "the same secret twice",
      {
        models,
        secrets: [
          { env: "K", hosts: ["a.b"] },
          { env: "K", hosts: ["c.d"] },
        ],
      },
    ],
    ["a secret host with a scheme", { models, secrets: [{ env: "K", hosts: ["https://a.b"] }] }],
    ["a lower-case method", { models, secrets: [{ env: "K", hosts: ["a.b"], methods: ["get"] }] }],
    ["an unknown method", { models, secrets: [{ env: "K", hosts: ["a.b"], methods: ["TRACE"] }] }],
    ["no methods at all", { models, secrets: [{ env: "K", hosts: ["a.b"], methods: [] }] }],
    [
      "the same method twice",
      { models, secrets: [{ env: "K", hosts: ["a.b"], methods: ["GET", "GET"] }] },
    ],
    ["a per-run budget above the total", { models, budget: { maxUsdPerRun: 20, maxUsdTotal: 10 } }],
    ["zero repeats", { models, repeats: 0 }],
    ["a judge with no spend limit", { models, judge: { maxUsd: 0 } }],
    ["an unknown judge key", { models, judge: { model: "m", temperature: 1 } }],
  ])("rejects %s", (_label, input) => {
    expect(ShakedownConfigSchema.safeParse(input).success).toBe(false);
  });
});

describe("secrets: methods (ADR 0069)", () => {
  const secret = (extra: object) =>
    ShakedownConfigSchema.parse({ models, secrets: [{ env: "K", hosts: ["a.b"], ...extra }] })
      .secrets[0]?.methods;

  it("are read-only when the config doesn't say: a forgotten setting can't let agents write", () => {
    expect(secret({})).toEqual(["GET", "HEAD", "OPTIONS"]);
  });

  it("can allow everything, for a sandbox or test-mode key", () => {
    expect(secret({ methods: "any" })).toBe("any");
  });

  it("can list methods, e.g. POST for a GraphQL API that reads with it", () => {
    expect(secret({ methods: ["GET", "POST"] })).toEqual(["GET", "POST"]);
  });
});

describe("judge", () => {
  it("is off unless the section is present, and fills in defaults when it is", () => {
    expect(ShakedownConfigSchema.parse({ models }).judge).toBeUndefined();
    // No model: the helper model's id, or DEFAULT_JUDGE_MODEL on OpenRouter (ADR 0070).
    expect(ShakedownConfigSchema.parse({ models, judge: {} }).judge).toEqual({ maxUsd: 2 });
    expect(
      ShakedownConfigSchema.parse({ models, judge: { model: "x/y", maxUsd: 0.5 } }).judge,
    ).toEqual({
      model: "x/y",
      maxUsd: 0.5,
    });
  });
});

describe("models (ADR 0070)", () => {
  const parse = (model: Record<string, unknown>) =>
    ShakedownConfigSchema.safeParse({ models: [model] });
  const messages = (model: Record<string, unknown>) => {
    const result = parse(model);
    return result.success ? [] : result.error.issues.map((i) => i.message);
  };
  const price = { inputPerMTok: 0.4, outputPerMTok: 1.6 };

  it("accept every preset, and a custom provider with protocol and address", () => {
    for (const model of [
      { provider: "openrouter", id: "a/b" },
      { provider: "openai", id: "gpt-4.1-mini", price },
      { provider: "anthropic", id: "claude-x", price },
      { provider: "ollama", id: "qwen3-coder", price: "free" },
      {
        provider: "custom",
        protocol: "anthropic",
        baseURL: "https://llm.example.com:8443/v1",
        keyEnv: "LLM_KEY",
        id: "m",
        price,
      },
    ]) {
      expect(parse(model).success, JSON.stringify(model)).toBe(true);
    }
  });

  it("need a price wherever the provider doesn't report cost, and refuse one on OpenRouter", () => {
    expect(messages({ provider: "openai", id: "gpt-4.1-mini" })[0]).toMatch(
      /spend limits need price/,
    );
    expect(messages({ provider: "ollama", id: "qwen3-coder" })[0]).toMatch(
      /spend limits need price/,
    );
    expect(messages({ provider: "openrouter", id: "a/b", price })[0]).toMatch(
      /reports what each call cost/,
    );
    expect(
      parse({ provider: "openai", id: "x", price: { inputPerMTok: -1, outputPerMTok: 1 } }).success,
    ).toBe(false);
  });

  it("need protocol and baseURL on a custom provider, and take protocol nowhere else", () => {
    expect(messages({ provider: "custom", id: "m", price })).toEqual([
      'a custom provider needs protocol: "openai" or "anthropic"',
      "a custom provider needs baseURL",
    ]);
    expect(messages({ provider: "openai", protocol: "anthropic", id: "m", price })[0]).toMatch(
      /only a custom provider takes protocol/,
    );
  });

  it("refuse an address that isn't http(s), or carries a query, fragment or user name", () => {
    for (const baseURL of [
      "ftp://llm.example.com/v1",
      "https://llm.example.com/v1?key=abc",
      "https://llm.example.com/v1#x",
      "https://user:pass@llm.example.com/v1",
    ]) {
      expect(parse({ provider: "openai", id: "m", baseURL, price }).success, baseURL).toBe(false);
    }
  });

  it("allow a helper model for Shakedown's own calls", () => {
    const helperModel = { provider: "anthropic", id: "claude-x", price };
    expect(ShakedownConfigSchema.parse({ models, helperModel }).helperModel).toEqual(helperModel);
    expect(
      ShakedownConfigSchema.safeParse({ models, helperModel: { provider: "openai", id: "x" } })
        .success,
    ).toBe(false);
  });
});

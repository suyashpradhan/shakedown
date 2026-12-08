import { type Model, ShakedownConfigSchema, ShakedownError } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import {
  configuredModel,
  costFromPrice,
  DEFAULT_HELPER_MODEL,
  describePrice,
  helperModelOf,
  isLoopback,
  modelKeys,
  modelsFromIds,
  openCodeModel,
  publicModel,
  resolveModel,
} from "./model-providers.js";

const price = { inputPerMTok: 0.4, outputPerMTok: 1.6 };
const gateway: Model = {
  provider: "custom",
  protocol: "openai",
  baseURL: "https://llm-gateway.internal.example.com:8443/v1/",
  keyEnv: "LLM_GATEWAY_KEY",
  id: "gpt-4.1-mini",
  price,
};
const config = (input: Record<string, unknown>) => ShakedownConfigSchema.parse(input);

describe("resolveModel", () => {
  it("fills in each preset's protocol, address and key", () => {
    expect(resolveModel({ provider: "openrouter", id: "a/b" })).toMatchObject({
      wire: "openrouter",
      baseURL: "https://openrouter.ai/api/v1",
      keyEnv: "OPENROUTER_API_KEY",
      host: "openrouter.ai",
      port: 443,
      price: "reported",
    });
    expect(resolveModel({ provider: "openai", id: "gpt-4.1-mini", price })).toMatchObject({
      wire: "openai",
      baseURL: "https://api.openai.com/v1",
      keyEnv: "OPENAI_API_KEY",
      host: "api.openai.com",
      price,
    });
    expect(resolveModel({ provider: "anthropic", id: "claude-x", price })).toMatchObject({
      wire: "anthropic",
      baseURL: "https://api.anthropic.com/v1",
      keyEnv: "ANTHROPIC_API_KEY",
      host: "api.anthropic.com",
    });
    expect(resolveModel({ provider: "ollama", id: "qwen3-coder", price: "free" })).toMatchObject({
      wire: "openai",
      baseURL: "http://localhost:11434/v1",
      keyEnv: undefined,
      host: "localhost",
      port: 11434,
      price: "free",
    });
  });

  it("takes a custom provider's protocol, address, port and key as written, without the trailing slash", () => {
    expect(resolveModel(gateway)).toMatchObject({
      wire: "openai",
      baseURL: "https://llm-gateway.internal.example.com:8443/v1",
      keyEnv: "LLM_GATEWAY_KEY",
      host: "llm-gateway.internal.example.com",
      port: 8443,
    });
  });

  it("lets a preset's address and key name be overridden", () => {
    const model: Model = {
      provider: "openai",
      id: "gpt-4.1-mini",
      baseURL: "https://eu.api.openai.com/v1",
      keyEnv: "OPENAI_EU_KEY",
      price,
    };
    expect(resolveModel(model)).toMatchObject({
      host: "eu.api.openai.com",
      keyEnv: "OPENAI_EU_KEY",
    });
  });

  it("refuses a custom model without its address, as a check's files record it", () => {
    expect(() => resolveModel({ provider: "custom", id: "x", price })).toThrow(ShakedownError);
  });
});

describe("prices", () => {
  it("work out a call's cost per million tokens, 0 when free, and leave OpenRouter's to OpenRouter", () => {
    const tokens = { inputTokens: 1_000_000, outputTokens: 500_000 };
    expect(costFromPrice(price, tokens)).toBeCloseTo(1.2, 10);
    expect(costFromPrice("free", tokens)).toBe(0);
    expect(costFromPrice("reported", tokens)).toBeUndefined();
  });

  it("are described for the report", () => {
    expect(describePrice(price)).toBe("$0.4 in / $1.6 out per 1M tokens");
    expect(describePrice("free")).toBe("free");
    expect(describePrice("reported")).toBe("reported by OpenRouter");
  });
});

describe("helperModelOf", () => {
  it("is helperModel when the config names one", () => {
    const helper = { provider: "anthropic", id: "claude-x", price } as const;
    expect(
      helperModelOf({ models: [{ provider: "openrouter", id: "a/b" }], helperModel: helper }),
    ).toEqual({ model: helper, explicit: true });
  });

  it("is OpenRouter with each job's default when the agents are on OpenRouter", () => {
    expect(helperModelOf({ models: [{ provider: "openrouter", id: "a/b" }] })).toEqual({
      model: DEFAULT_HELPER_MODEL,
      explicit: false,
    });
  });

  it("is the first agent model otherwise, so one provider's key is enough", () => {
    const first = { provider: "anthropic", id: "claude-x", price } as const;
    expect(helperModelOf({ models: [first, gateway] })).toEqual({ model: first, explicit: true });
  });
});

describe("modelKeys", () => {
  it("lists each key once, with every host it may go to, the helper's included", () => {
    const keys = modelKeys(
      config({
        models: [
          { provider: "openai", id: "gpt-4.1-mini", price },
          { provider: "openai", id: "gpt-4.1", baseURL: "https://eu.api.openai.com/v1", price },
          { provider: "ollama", id: "qwen3-coder", price: "free" },
        ],
        helperModel: { provider: "anthropic", id: "claude-x", price },
      }),
    );
    expect([...keys]).toEqual([
      ["OPENAI_API_KEY", ["api.openai.com", "eu.api.openai.com"]],
      ["ANTHROPIC_API_KEY", ["api.anthropic.com"]],
    ]);
  });

  it("needs no OpenRouter key when nothing runs on OpenRouter", () => {
    const keys = modelKeys(config({ models: [{ provider: "anthropic", id: "claude-x", price }] }));
    expect([...keys.keys()]).toEqual(["ANTHROPIC_API_KEY"]);
  });
});

describe("modelsFromIds", () => {
  it("keeps a listed model's provider and price, and takes other ids as OpenRouter's on OpenRouter", () => {
    expect(modelsFromIds(["gpt-4.1-mini"], [gateway])).toEqual([gateway]);
    expect(modelsFromIds(["x/y"], [{ provider: "openrouter", id: "a/b" }])).toEqual([
      { provider: "openrouter", id: "x/y" },
    ]);
  });

  it("refuses an unlisted id on a provider that needs a price", () => {
    expect(() => modelsFromIds(["gpt-5"], [gateway])).toThrow(/isn't in the config's models/);
  });
});

describe("publicModel and configuredModel", () => {
  it("records provider, id and price, never the address or key name", () => {
    expect(publicModel(gateway)).toEqual({ provider: "custom", id: "gpt-4.1-mini", price });
    expect(JSON.stringify(publicModel(gateway))).not.toContain("internal.example.com");
  });

  it("finds the config's full model for a recorded one, and says when it's gone", () => {
    expect(configuredModel(publicModel(gateway), [gateway])).toBe(gateway);
    expect(configuredModel({ provider: "openrouter", id: "a/b" }, [])).toEqual({
      provider: "openrouter",
      id: "a/b",
    });
    expect(() => configuredModel(publicModel(gateway), [])).toThrow(/no longer list/);
  });
});

describe("isLoopback", () => {
  it("is this machine's names and addresses only", () => {
    for (const host of ["localhost", "ollama.localhost", "127.0.0.1", "127.1.2.3", "::1"]) {
      expect(isLoopback(host), host).toBe(true);
    }
    for (const host of [
      "api.openai.com",
      "10.0.0.5",
      "host.docker.internal",
      "localhost.example.com",
    ]) {
      expect(isLoopback(host), host).toBe(false);
    }
  });
});

describe("openCodeModel", () => {
  it("uses OpenCode's built-in OpenRouter entry as it is", () => {
    expect(openCodeModel(resolveModel({ provider: "openrouter", id: "a/b" }))).toEqual({
      provider: "openrouter",
      id: "a/b",
    });
  });

  it("declares an OpenAI-format model with its price, its address and its key's variable", () => {
    expect(openCodeModel(resolveModel(gateway))).toEqual({
      provider: "shakedown",
      id: "gpt-4.1-mini",
      providerConfig: {
        npm: "@ai-sdk/openai-compatible",
        name: "custom",
        options: {
          baseURL: "https://llm-gateway.internal.example.com:8443/v1",
          apiKey: "{env:LLM_GATEWAY_KEY}",
        },
        models: {
          "gpt-4.1-mini": {
            name: "gpt-4.1-mini",
            tool_call: true,
            cost: { input: 0.4, output: 1.6 },
          },
        },
      },
    });
  });

  it("declares an Anthropic model on OpenCode's anthropic entry, and a free model at no cost", () => {
    expect(
      openCodeModel(resolveModel({ provider: "anthropic", id: "claude-x", price: "free" })),
    ).toEqual({
      provider: "anthropic",
      id: "claude-x",
      providerConfig: {
        options: { baseURL: "https://api.anthropic.com/v1", apiKey: "{env:ANTHROPIC_API_KEY}" },
        models: {
          "claude-x": { name: "claude-x", tool_call: true, cost: { input: 0, output: 0 } },
        },
      },
    });
  });

  it("sends no key to a server that needs none", () => {
    const model = openCodeModel(
      resolveModel({
        provider: "custom",
        protocol: "openai",
        baseURL: "https://vllm.example.com/v1",
        id: "m",
        price: "free",
      }),
    );
    expect(model.providerConfig?.options).toEqual({ baseURL: "https://vllm.example.com/v1" });
  });
});

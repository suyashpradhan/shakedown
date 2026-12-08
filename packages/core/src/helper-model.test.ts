import { ShakedownConfigSchema, ShakedownError } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import { checkKeyRoles } from "./config.js";
import { checkModels } from "./doctor.js";
import { helperModelId, productKeys, resolveHelper } from "./helper-model.js";
import { inspectSecrets, type ResolvedSecret, Secret } from "./secrets.js";

const price = { inputPerMTok: 3, outputPerMTok: 15 };
const anthropicOnly = ShakedownConfigSchema.parse({
  models: [{ provider: "anthropic", id: "claude-x", price }],
  secrets: [{ env: "EXAMPLE_KEY", hosts: ["api.example.test"] }],
});
const key = (name: string, hosts: string[]): ResolvedSecret => ({
  secret: new Secret(name, `${name.toLowerCase()}_value_0001`),
  hosts,
  methods: "any",
});

describe("resolveHelper", () => {
  it("uses the first agent model's provider and key when nothing runs on OpenRouter", () => {
    const helper = resolveHelper(anthropicOnly, [key("ANTHROPIC_API_KEY", ["api.anthropic.com"])]);
    expect(helper).toMatchObject({
      model: { provider: "anthropic", id: "claude-x" },
      explicit: true,
      resolved: { wire: "anthropic", host: "api.anthropic.com" },
    });
    expect(helper.apiKey?.name).toBe("ANTHROPIC_API_KEY");
  });

  it("names the missing key", () => {
    expect(() => resolveHelper(anthropicOnly, [])).toThrow(
      expect.objectContaining({ code: "MISSING_SECRET", message: "not set: ANTHROPIC_API_KEY" }),
    );
  });

  it("needs no key for a server that takes none", () => {
    const config = ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: "a/b" }],
      helperModel: { provider: "ollama", id: "qwen3-coder", price: "free" },
    });
    expect(resolveHelper(config, []).apiKey).toBeUndefined();
  });
});

describe("helperModelId", () => {
  it("is the command's choice, else the configured helper's id, else the job's default", () => {
    const configured = resolveHelper(anthropicOnly, [key("ANTHROPIC_API_KEY", [])]);
    const openRouter = resolveHelper(
      ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: "a/b" }] }),
      [key("OPENROUTER_API_KEY", [])],
    );
    expect(helperModelId(configured, "chosen", "job-default")).toBe("chosen");
    expect(helperModelId(configured, undefined, "job-default")).toBe("claude-x");
    expect(helperModelId(openRouter, undefined, "job-default")).toBe("job-default");
  });
});

describe("model keys and product keys", () => {
  it("scope each model key to its own host, and need no OpenRouter key without OpenRouter", () => {
    const statuses = inspectSecrets(anthropicOnly, {
      ANTHROPIC_API_KEY: "sk-ant-x_0001",
      EXAMPLE_KEY: "ex_0001",
    });
    expect(statuses.map((s) => [s.name, s.hosts, s.methods])).toEqual([
      ["ANTHROPIC_API_KEY", ["api.anthropic.com"], "any"],
      ["EXAMPLE_KEY", ["api.example.test"], ["GET", "HEAD", "OPTIONS"]],
    ]);
  });

  it("give tasks only the product's keys", () => {
    const secrets = [
      key("ANTHROPIC_API_KEY", ["api.anthropic.com"]),
      key("EXAMPLE_KEY", ["api.example.test"]),
    ];
    expect(productKeys(anthropicOnly, secrets).map((s) => s.secret.name)).toEqual(["EXAMPLE_KEY"]);
  });

  it("refuse one variable as both a model's key and a product key", () => {
    const both = ShakedownConfigSchema.parse({
      models: [{ provider: "openai", id: "gpt-4.1-mini", price }],
      secrets: [{ env: "OPENAI_API_KEY", hosts: ["api.openai.com"] }],
    });
    expect(() => checkKeyRoles(both, "shakedown.config.ts")).toThrow(ShakedownError);
    expect(() => checkKeyRoles(both, "shakedown.config.ts")).toThrow(
      /a model's key and also listed in secrets/,
    );
    expect(() => checkKeyRoles(anthropicOnly, "shakedown.config.ts")).not.toThrow();
  });
});

describe("doctor's model checks", () => {
  const loaded = (input: Record<string, unknown>) => ({
    path: "/p/shakedown.config.ts",
    config: ShakedownConfigSchema.parse(input),
    paths: { tasksDir: "/p/tasks", outDir: "/p/.shakedown" },
    hash: "h",
  });

  it("say nothing when all is well", () => {
    expect(
      checkModels(loaded({ models: [{ provider: "anthropic", id: "claude-x", price }] })),
    ).toEqual([]);
  });

  it("warn that a free model has no spend limit, and nothing more for a local model on its own port", () => {
    const checks = checkModels(
      loaded({ models: [{ provider: "ollama", id: "qwen3-coder", price: "free" }] }),
    );
    expect(checks.map((c) => [c.status, c.summary])).toEqual([
      [
        "warn",
        "Model qwen3-coder is free, so no spend limit applies to it: only each task's maxSteps bounds a run",
      ],
    ]);
  });

  it("warn about an agent model on this machine below port 1024: the sandbox can't tunnel to it", () => {
    const checks = checkModels(
      loaded({
        models: [
          {
            provider: "custom",
            protocol: "openai",
            baseURL: "http://localhost/v1",
            id: "local-x",
            price,
          },
        ],
      }),
    );
    expect(checks.map((c) => [c.status, c.summary])).toEqual([
      [
        "warn",
        "Model local-x is at http://localhost/v1, on this machine at port 80: the sandbox reaches this machine only on a port of 1024 or above",
      ],
    ]);
  });

  it("don't warn about a local helper model: Shakedown's own calls run on this machine", () => {
    const checks = checkModels(
      loaded({
        models: [{ provider: "anthropic", id: "claude-x", price }],
        helperModel: { provider: "ollama", id: "qwen3-coder", price: "free" },
      }),
    );
    expect(checks.map((c) => c.summary)).toEqual([
      "Model qwen3-coder is free, so no spend limit applies to it: only each task's maxSteps bounds a run",
    ]);
  });
});

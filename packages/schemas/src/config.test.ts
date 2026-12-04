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
    ["a per-run budget above the total", { models, budget: { maxUsdPerRun: 20, maxUsdTotal: 10 } }],
    ["zero repeats", { models, repeats: 0 }],
  ])("rejects %s", (_label, input) => {
    expect(ShakedownConfigSchema.safeParse(input).success).toBe(false);
  });
});

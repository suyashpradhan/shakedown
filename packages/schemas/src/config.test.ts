import { describe, expect, it } from "vitest";
import { DEFAULT_JUDGE_MODEL, ShakedownConfigSchema } from "./index.js";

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
    ["a judge with no spend limit", { models, judge: { maxUsd: 0 } }],
    ["an unknown judge key", { models, judge: { model: "m", temperature: 1 } }],
  ])("rejects %s", (_label, input) => {
    expect(ShakedownConfigSchema.safeParse(input).success).toBe(false);
  });
});

describe("judge", () => {
  it("is off unless the section is present, and fills in defaults when it is", () => {
    expect(ShakedownConfigSchema.parse({ models }).judge).toBeUndefined();
    expect(ShakedownConfigSchema.parse({ models, judge: {} }).judge).toEqual({
      model: DEFAULT_JUDGE_MODEL,
      maxUsd: 2,
    });
    expect(
      ShakedownConfigSchema.parse({ models, judge: { model: "x/y", maxUsd: 0.5 } }).judge,
    ).toEqual({
      model: "x/y",
      maxUsd: 0.5,
    });
  });
});

import { describe, expect, it } from "vitest";
import { CheckAnalysisSchema } from "./analysis.js";
import { SCHEMA_VERSION } from "./common.js";

const saved = {
  schemaVersion: SCHEMA_VERSION,
  checkId: "20261204-120000-esim-test-cc11",
  analyzedAt: "2026-12-04T13:00:00.000Z",
  classifierModel: null,
  docsShown: false,
  costUsd: 0,
  summaries: [],
  classifications: [],
  findings: [],
  unreadable: [],
};

describe("CheckAnalysisSchema", () => {
  it("reads analyses saved before the Shakedown Score existed", () => {
    expect(CheckAnalysisSchema.parse(saved).score).toBeUndefined();
    expect(CheckAnalysisSchema.parse({ ...saved, score: null }).score).toBeNull();
  });

  it("refuses a score outside 0 to 100", () => {
    const score = {
      value: 101,
      counted: 1,
      passed: 1,
      guessed: 0,
      leftOut: { errors: 0, taskDefect: 0, environment: 0 },
      unclassified: 0,
      tasks: [],
      models: [],
    };
    expect(CheckAnalysisSchema.safeParse({ ...saved, score }).success).toBe(false);
    expect(
      CheckAnalysisSchema.safeParse({ ...saved, score: { ...score, value: 100 } }).success,
    ).toBe(true);
  });
});

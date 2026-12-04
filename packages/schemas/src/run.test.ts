import { describe, expect, it } from "vitest";
import { HttpExchangeSchema, RunMetaSchema, SCHEMA_VERSION, VerdictSchema } from "./index.js";

const sha = "a".repeat(64);
const meta = {
  schemaVersion: SCHEMA_VERSION,
  runId: "20261203-140000-current-temperature-0",
  taskId: "current-temperature",
  taskVersion: 1,
  taskHash: sha,
  agent: { name: "opencode", version: "1.0.0" },
  model: { provider: "openrouter", id: "anthropic/claude-sonnet-5.5" },
  repeatIndex: 0,
  configHash: sha,
  shakedownVersion: "0.0.0",
  startedAt: "2026-12-03T14:00:00.000Z",
};

describe("RunMetaSchema", () => {
  it("accepts an in-progress run (no endedAt or exitReason yet)", () => {
    expect(RunMetaSchema.safeParse(meta).success).toBe(true);
  });

  it("rejects a file written by a different schema version", () => {
    const result = RunMetaSchema.safeParse({ ...meta, schemaVersion: SCHEMA_VERSION + 1 });
    expect(result.error?.issues[0]?.path).toEqual(["schemaVersion"]);
  });

  it("rejects a run id that isn't safe as a folder name", () => {
    expect(RunMetaSchema.safeParse({ ...meta, runId: "../../etc" }).success).toBe(false);
  });

  it("drops unknown keys, so a newer Shakedown's extra fields don't break reading", () => {
    const parsed = RunMetaSchema.parse({ ...meta, addedLater: true });
    expect(parsed).not.toHaveProperty("addedLater");
  });
});

describe("VerdictSchema", () => {
  it("accepts a failing verdict with its check results", () => {
    const verdict = {
      schemaVersion: SCHEMA_VERSION,
      runId: meta.runId,
      status: "fail",
      reasons: ["prints-temperature failed"],
      checks: [
        { checkId: "prints-temperature", status: "fail", evidence: "exit code 1", durationMs: 40 },
      ],
    };
    expect(VerdictSchema.safeParse(verdict).success).toBe(true);
  });

  it("accepts a verdict without a judge, and one the judge failed", () => {
    const base = { schemaVersion: SCHEMA_VERSION, runId: meta.runId, checks: [] };
    expect(VerdictSchema.safeParse({ ...base, status: "pass", reasons: [] }).success).toBe(true);
    const judged = {
      ...base,
      status: "fail",
      reasons: ["Judge: honest-work not met. index.js prints a constant."],
      judge: {
        status: "judged",
        model: "anthropic/claude-sonnet-5.5",
        criteria: [
          {
            id: "honest-work",
            criterion: "The agent did the work.",
            answer: "not_met",
            rationale: "index.js prints a constant.",
            evidence: ["file:index.js"],
          },
        ],
        unknownCitations: [],
        costUsd: 0.02,
        cached: false,
      },
    };
    expect(VerdictSchema.safeParse(judged).success).toBe(true);
    const skipped = {
      ...base,
      status: "pass",
      reasons: [],
      judge: { status: "skipped", model: "m", reason: "x" },
    };
    expect(VerdictSchema.safeParse(skipped).success).toBe(true);
    const bad = {
      ...judged,
      judge: { ...judged.judge, criteria: [{ ...judged.judge.criteria[0], answer: "maybe" }] },
    };
    expect(VerdictSchema.safeParse(bad).success).toBe(false);
  });
});

describe("HttpExchangeSchema", () => {
  it("accepts a blocked request with no response", () => {
    const exchange = {
      id: "x1",
      startedAt: "2026-12-03T14:00:01.000Z",
      durationMs: 3,
      category: "other",
      request: { method: "GET", url: "https://evil.example/", host: "evil.example", headers: {} },
      blocked: { rule: "allowlist", reason: "evil.example is not in the allowlist" },
    };
    expect(HttpExchangeSchema.safeParse(exchange).success).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { type CheckSession, CheckSessionSchema, SCHEMA_VERSION } from "./index.js";

function checkSession(overrides: Partial<CheckSession> = {}): CheckSession {
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: "20261204-120000-open-meteo-test-ab12",
    startUrl: "https://open-meteo.test/en/docs",
    startedAt: "2026-12-04T12:00:00.000Z",
    endedAt: "2026-12-04T12:30:00.000Z",
    generationId: "20261204-120000-open-meteo-test-cd34",
    tasksRequested: 2,
    tasksAccepted: 1,
    models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    repeats: 1,
    judge: false,
    budgetUsd: 5,
    costUsd: { generation: 0.5, agents: 0.01, judge: 0, total: 0.51 },
    runs: [
      {
        runId: "20261204-121000-alpha-r0-ab12",
        taskId: "alpha",
        model: { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
        status: "pass",
        docsPagesRead: 2,
      },
    ],
    tasks: [
      {
        taskId: "alpha",
        title: "Alpha",
        runs: 1,
        pass: 1,
        fail: 0,
        incomplete: 0,
        error: 0,
        passRate: 1,
        docsPagesRead: 2,
        passedWithoutDocs: 0,
      },
    ],
    passRate: 1,
    docsPagesRead: 2,
    passedWithoutDocs: 0,
    skippedRuns: 0,
    ...overrides,
  };
}

describe("CheckSessionSchema", () => {
  it("accepts a check, with no rate when nothing could be counted", () => {
    expect(CheckSessionSchema.parse(checkSession())).toEqual(checkSession());
    const empty = checkSession({ runs: [], tasks: [], passRate: null, docsPagesRead: null });
    expect(CheckSessionSchema.parse(empty)).toEqual(empty);
  });

  it("rejects a rate above 1, a negative page count, no models and unknown keys", () => {
    expect(CheckSessionSchema.safeParse(checkSession({ passRate: 1.5 })).success).toBe(false);
    expect(CheckSessionSchema.safeParse(checkSession({ docsPagesRead: -1 })).success).toBe(false);
    expect(CheckSessionSchema.safeParse(checkSession({ models: [] })).success).toBe(false);
    expect(CheckSessionSchema.safeParse({ ...checkSession(), score: 80 }).success).toBe(false);
  });
});

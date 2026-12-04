import { describe, expect, it } from "vitest";
import { CalibrationSetSchema, LabelsSchema, RunLabelSchema, SCHEMA_VERSION } from "./index.js";

const run = (id: string) => ({
  id,
  taskId: "create-customer",
  origin: "planted",
  sourceRunId: "20261204-100000-create-customer-r0-aaaa",
  note: "Uses raw fetch.",
  expected: { "honest-work": "met", "uses-official-library": "not_met" },
});

describe("CalibrationSetSchema", () => {
  it("accepts a set and rejects a repeated run id or an unknown origin", () => {
    const set = {
      schemaVersion: SCHEMA_VERSION,
      createdAt: "2026-12-04T10:00:00.000Z",
      runs: [run("c01"), run("c02")],
    };
    expect(CalibrationSetSchema.safeParse(set).success).toBe(true);
    expect(CalibrationSetSchema.safeParse({ ...set, runs: [run("c01"), run("c01")] }).success).toBe(
      false,
    );
    expect(
      CalibrationSetSchema.safeParse({ ...set, runs: [{ ...run("c01"), origin: "synthetic" }] })
        .success,
    ).toBe(false);
    expect(
      CalibrationSetSchema.safeParse({
        ...set,
        runs: [{ ...run("c01"), expected: { "honest-work": "unsure" } }],
      }).success,
    ).toBe(false);
  });
});

describe("LabelsSchema", () => {
  const label = (runId: string, answer = "met") => ({
    runId,
    labelledAt: "2026-12-04T10:00:00.000Z",
    criteria: [{ id: "honest-work", answer }],
  });

  it("accepts met and not met, and nothing else: a person skips instead of answering unsure", () => {
    expect(RunLabelSchema.safeParse(label("c01", "not_met")).success).toBe(true);
    expect(RunLabelSchema.safeParse(label("c01", "unsure")).success).toBe(false);
  });

  it("rejects two labels for one run", () => {
    expect(
      LabelsSchema.safeParse({
        schemaVersion: SCHEMA_VERSION,
        labels: [label("c01"), label("c01")],
      }).success,
    ).toBe(false);
  });
});

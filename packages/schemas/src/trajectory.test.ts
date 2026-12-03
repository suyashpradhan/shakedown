import { describe, expect, expectTypeOf, it } from "vitest";
import { type TrajectoryStep, type TrajectoryStepKind, TrajectoryStepSchema } from "./index.js";

const at = "2026-12-03T14:00:00.000Z";
const preview = { text: "ok", totalBytes: 2, truncated: false };

const examples: TrajectoryStep[] = [
  { index: 0, at, kind: "message", role: "user", text: "Print the temperature in Berlin" },
  { index: 1, at, kind: "reasoning", text: "I should read the docs first." },
  { index: 2, at, kind: "tool_call", callId: "c1", tool: "webfetch", input: { url: "https://x" } },
  { index: 3, at, kind: "tool_result", callId: "c1", output: preview, isError: false },
  { index: 4, at, kind: "shell", command: "node weather.js", exitCode: 0, output: preview },
  { index: 5, at, kind: "file_edit", path: "weather.js", operation: "create" },
  { index: 6, at, kind: "http", exchangeId: "x1" },
  { index: 7, at, kind: "error", source: "agent", message: "rate limited" },
  { index: 8, at, kind: "usage", inputTokens: 1200, outputTokens: 300, costUsd: 0.004 },
];

describe("TrajectoryStepSchema", () => {
  it("round-trips one example of every kind through JSON", () => {
    for (const step of examples) {
      expect(TrajectoryStepSchema.parse(JSON.parse(JSON.stringify(step)))).toEqual(step);
    }
  });

  it("has an example for every kind, so a new kind can't go untested", () => {
    const kinds = new Set(examples.map((step) => step.kind));
    expect(kinds.size).toBe(TrajectoryStepSchema.options.length);
  });

  it("rejects an unknown kind", () => {
    expect(TrajectoryStepSchema.safeParse({ index: 0, at, kind: "thought" }).success).toBe(false);
  });

  it("rejects negative token counts", () => {
    const usage = { index: 0, at, kind: "usage", inputTokens: -1, outputTokens: 0 };
    expect(TrajectoryStepSchema.safeParse(usage).success).toBe(false);
  });

  it("exposes the kinds as a type", () => {
    expectTypeOf<TrajectoryStepKind>().toEqualTypeOf<
      | "message"
      | "reasoning"
      | "tool_call"
      | "tool_result"
      | "shell"
      | "file_edit"
      | "http"
      | "error"
      | "usage"
    >();
  });
});

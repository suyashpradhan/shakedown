import { describe, expect, it } from "vitest";
import { bundle, FINDING, fixes, runDetail } from "../testing/fixtures.js";
import { taskRows } from "./derive.js";
import { findingText, fixText, taskText } from "./filter.js";
import { matchesFilter } from "./keys.js";
import { stepText, timeline } from "./run.js";

describe("what the filters search", () => {
  it("finds a task by its title, id, prompt or a check's description", () => {
    const [row] = taskRows(bundle()).filter((r) => r.taskId === "air-quality");
    if (row === undefined) throw new Error("no air-quality row");
    const text = taskText(row);
    for (const q of ["air quality", "air-quality", "write forecast.mjs", "forecast endpoint"]) {
      expect(matchesFilter(q, ...text), q).toBe(true);
    }
    expect(matchesFilter("berlin", ...text)).toBe(false);
  });

  it("finds a finding by its title, category, task, run or root cause", () => {
    const text = findingText(FINDING);
    for (const q of [
      FINDING.title.split(" ")[0] ?? "",
      "docs gap",
      "air-quality",
      "run-7",
      "isn't linked",
    ]) {
      expect(matchesFilter(q, ...text), q).toBe(true);
    }
    expect(matchesFilter("run-4", ...text)).toBe(false);
  });

  it("finds a fix by its summary, its finding's title or its rationale", () => {
    const [fix] = fixes().fixes;
    if (fix?.status !== "proposed") throw new Error("no proposed fix");
    const text = fixText(bundle(), fix);
    expect(matchesFilter(fix.summary, ...text)).toBe(true);
    expect(matchesFilter(fix.rationale.split(" ").slice(0, 3).join(" "), ...text)).toBe(true);
    expect(matchesFilter(FINDING.title, ...text)).toBe(true);
  });

  it("finds a step by what it said, ran or called", () => {
    const steps = timeline(runDetail().trajectory);
    const texts = steps.map(stepText);
    expect(texts.some((t) => t.length > 0)).toBe(true);
    const shell = steps.find((s) => s.kind === "shell");
    if (shell?.kind === "shell") expect(stepText(shell)).toContain(shell.command);
    const call = steps.find((s) => s.kind === "tool_call");
    if (call?.kind === "tool_call") expect(stepText(call)).toContain(call.tool);
  });
});

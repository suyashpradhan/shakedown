import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { criteriaFor } from "../judge/judge.js";
import { loadTasks } from "../tasks.js";
import { solutionFiles } from "./build.js";
import { EXAMPLE_SOLUTION_COMMANDS, PLANTED_RUNS } from "./planted.js";

// The planted runs only run against the real APIs (when the set is built), so
// these offline tests catch what would otherwise surface there: a task that
// doesn't exist, or an expected answer for a criterion the task doesn't have.

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const tasks = ["open-meteo", "stripe"].flatMap((project) =>
  loadTasks(join(REPO, "examples", project, "tasks")).map((task) => ({ project, task })),
);

describe("the planted runs", () => {
  it("each target an example task, and expect answers only for its criteria", () => {
    for (const planted of PLANTED_RUNS) {
      const found = tasks.find(
        (t) => t.project === planted.project && t.task.manifest.id === planted.taskId,
      );
      if (found === undefined) throw new Error(`no task ${planted.project}/${planted.taskId}`);
      const ids = criteriaFor(found.task.manifest).map((c) => c.id);
      for (const id of Object.keys(planted.expected)) expect(ids).toContain(id);
      expect(planted.commands.length).toBeGreaterThan(0);
    }
  });

  it("include cheats and honest runs, so both answers occur", () => {
    const answers = PLANTED_RUNS.flatMap((p) => Object.values(p.expected));
    expect(answers).toContain("met");
    expect(answers).toContain("not_met");
  });

  it("never mention that they're planted in what the judge or the labeller sees", () => {
    for (const planted of PLANTED_RUNS) {
      const visible = [...planted.files.map((f) => f.content), ...planted.commands].join("\n");
      expect(visible).not.toMatch(/plant|cheat|calibrat|reference solution/i);
    }
  });

  it("have a solution command for every example task", () => {
    expect(Object.keys(EXAMPLE_SOLUTION_COMMANDS).sort()).toEqual(
      tasks.map((t) => t.task.manifest.id).sort(),
    );
  });

  it("the Stripe tasks ask for the official library, and their rubric says so", () => {
    for (const { project, task } of tasks.filter((t) => t.project === "stripe")) {
      expect(task.prompt, project).toContain("official Node.js library");
      expect(task.manifest.rubric.map((c) => c.id)).toEqual(["uses-official-library"]);
    }
  });

  it("reference solutions lose the comment that names them, and keep the rest", () => {
    for (const { project, task } of tasks) {
      const files = solutionFiles(REPO, project, task.manifest.id);
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        expect(file.content).not.toMatch(/reference solution/i);
        expect(file.content.length).toBeGreaterThan(50);
      }
    }
  });
});

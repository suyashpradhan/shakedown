import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { loadTasks } from "./tasks.js";

// The example projects in examples/ are documentation people copy from, so
// they must stay valid as the schemas change. Offline: nothing runs here.
// examples.live.test.ts runs each task with its reference solution. The
// library and GitHub Actions examples have no tasks; their own tests are
// api-docs.test.ts and examples-workflow.test.ts. in-house-api's tasks run in
// examples-in-house.test.ts, against its own server.

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const examples = readdirSync(EXAMPLES, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const projects = examples.filter((name) => existsSync(join(EXAMPLES, name, "tasks")));

describe("example projects", () => {
  it("exist", () => {
    expect(examples.sort()).toEqual([
      "github-actions",
      "in-house-api",
      "library",
      "open-meteo",
      "stripe",
    ]);
    expect(projects.sort()).toEqual(["in-house-api", "open-meteo", "stripe"]);
  });

  for (const project of projects) {
    describe(project, () => {
      it("has a valid config and valid tasks, each with a reference solution", async () => {
        const loaded = await loadConfig({
          configPath: join(EXAMPLES, project, "shakedown.config.ts"),
        });
        const tasks = loadTasks(loaded.paths.tasksDir);
        expect(tasks.length).toBeGreaterThan(0);
        for (const task of tasks) {
          expect(existsSync(join(EXAMPLES, project, "solutions", task.manifest.id))).toBe(true);
        }
      });

      it("keeps reference solutions out of the task folders, where the agent would see them", () => {
        for (const task of readdirSync(join(EXAMPLES, project, "tasks"))) {
          expect(existsSync(join(EXAMPLES, project, "tasks", task, "solutions"))).toBe(false);
        }
      });
    });
  }

  it("in-house-api: the read-only config differs only in the key's methods", async () => {
    const [writes, readOnly] = await Promise.all(
      ["shakedown.config.ts", "shakedown.readonly.config.ts"].map(async (file) =>
        loadConfig({ configPath: join(EXAMPLES, "in-house-api", file) }),
      ),
    );
    expect(writes?.config.secrets.map((s) => s.methods)).toEqual(["any"]);
    expect(readOnly?.config.secrets.map((s) => s.methods)).toEqual([["GET", "HEAD", "OPTIONS"]]);
    expect({ ...readOnly?.config, secrets: [] }).toEqual({ ...writes?.config, secrets: [] });
  });
});

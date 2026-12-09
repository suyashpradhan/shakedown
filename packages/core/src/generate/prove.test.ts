import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCKER_LABEL_PREFIX } from "@shakedownhq/runner";
import {
  ShakedownConfigSchema,
  type TaskManifestInput,
  TaskManifestSchema,
} from "@shakedownhq/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LoadedConfig } from "../config.js";
import { loadTask } from "../tasks.js";
import { type Proof, proveTasks, taskYaml } from "./prove.js";
import type { ValidTask } from "./validate.js";

// Reference solutions through the real orchestrator, sandbox and checks,
// offline: these tasks need no network.

const work = mkdtempSync(join(tmpdir(), "shakedown-prove-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const HOSTILE = "my file $(touch pwned).txt";

function task(
  id: string,
  checks: TaskManifestInput["checks"],
  solution: ValidTask["solution"],
): ValidTask {
  return {
    manifest: TaskManifestSchema.parse({
      id,
      title: `Task ${id}`,
      version: 1,
      target: { docsUrl: "https://docs.example.test/" },
      difficulty: "easy",
      timeoutSec: 120,
      maxSteps: 40,
      docsPages: ["https://docs.example.test/start"],
      checks,
    }),
    prompt: `Do ${id}.\n`,
    solution,
    whyDocsNeeded: "a fact",
    promptLeaks: [],
  };
}

const passing = task(
  "writes-and-runs",
  [
    { id: "out-file", description: "Wrote out.txt.", type: "fileExists", path: "out.txt" },
    {
      id: "says-hello",
      description: "Prints hello 42.",
      type: "commandOutputMatches",
      command: "node src/app.js",
      pattern: "^hello 42$",
    },
    {
      id: "no-injection",
      description: "A file name was never run as shell.",
      type: "commandSucceeds",
      command: "test ! -e pwned",
    },
  ],
  {
    files: [
      {
        path: "src/app.js",
        content: 'require("node:fs").writeFileSync("out.txt", "x"); console.log("hello 42");\n',
      },
      { path: HOSTILE, content: "careful\n" },
    ],
    commands: ["node src/app.js"],
  },
);

const failing = task(
  "fails-its-check",
  [
    {
      id: "answer-is-42",
      description: "The answer is 42.",
      type: "commandOutputMatches",
      command: "cat answer.txt",
      pattern: "^42$",
    },
  ],
  {
    files: [{ path: "answer.txt", content: "41\n" }],
    commands: ["echo running; echo oops >&2; exit 3", "touch ran-second"],
  },
);

const loaded: LoadedConfig = {
  path: join(work, "shakedown.config.ts"),
  config: ShakedownConfigSchema.parse({
    models: [
      { provider: "openrouter", id: "a/one" },
      { provider: "openrouter", id: "b/two" },
    ],
    repeats: 3,
  }),
  paths: { tasksDir: join(work, "tasks"), outDir: join(work, "project-out") },
  hash: "0".repeat(64),
};

describe("proveTasks (Docker)", () => {
  let proofs: Proof[];
  const runsOutDir = join(work, "generation");
  const dir = join(runsOutDir, "attempt-1", "tasks");

  beforeAll(async () => {
    proofs = await proveTasks({
      tasks: [passing, failing],
      dir,
      loaded,
      runsOutDir,
      secrets: [],
      labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "prove" },
    });
  }, 900_000);

  it("passes a task whose solution meets its checks", () => {
    expect(proofs[0]).toMatchObject({
      taskId: "writes-and-runs",
      passed: true,
      infraError: false,
      problems: [],
      commands: [
        { command: "node src/app.js", exitCode: 0, timedOut: false, stdout: "hello 42\n" },
      ],
    });
  });

  it("fails one whose solution doesn't, with the failed check and what the commands printed", () => {
    const proof = proofs[1];
    expect(proof?.passed).toBe(false);
    expect(proof?.infraError).toBe(false);
    // The first command failed, so the second never ran.
    expect(proof?.commands.map((c) => [c.command, c.exitCode])).toEqual([
      ["echo running; echo oops >&2; exit 3", 3],
    ]);
    const text = proof?.problems.join("\n") ?? "";
    expect(text).toContain("The reference solution ran in the sandbox and the task didn't pass:");
    expect(text).toContain("Failed: The answer is 42.");
    expect(text).toContain("$ echo running; echo oops >&2; exit 3  (exit 3)");
    expect(text).toContain("stdout:\nrunning");
    expect(text).toContain("stderr:\noops");
  });

  it("runs each task once, whatever the config's models and repeats, and saves runs apart", () => {
    const runs = readdirSync(join(runsOutDir, "runs"));
    expect(runs).toHaveLength(2);
    expect(proofs.map((p) => p.runId).sort()).toEqual([...runs].sort());
    expect(existsSync(loaded.paths.outDir)).toBe(false);
  });

  it("writes task folders the real loader accepts, with no solution in them", () => {
    expect(readdirSync(join(dir, "writes-and-runs")).sort()).toEqual(["prompt.md", "task.yaml"]);
    const reloaded = loadTask(join(dir, "writes-and-runs"));
    expect(reloaded.manifest).toEqual(passing.manifest);
    expect(reloaded.prompt).toBe(passing.prompt);
    expect(readFileSync(join(dir, "writes-and-runs", "task.yaml"), "utf8")).toMatch(
      /^# Generated by Shakedown/,
    );
  });
});

describe("taskYaml", () => {
  it("doesn't fold long lines, so regexes stay on one line", () => {
    const long = task(
      "long",
      [
        {
          id: "c",
          description: "d",
          type: "commandOutputMatches",
          command: "node index.js",
          pattern: `^${"a".repeat(200)}$`,
        },
      ],
      { files: [], commands: [] },
    );
    expect(taskYaml(long.manifest)).toContain(`pattern: ^${"a".repeat(200)}$`);
  });
});

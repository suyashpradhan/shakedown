import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShakedownError } from "@shakedown-dev/schemas";
import { afterAll, describe, expect, it } from "vitest";
import { loadTask, loadTasks } from "./tasks.js";

// Real task folders in a temporary directory.

const work = mkdtempSync(join(tmpdir(), "shakedown-tasks-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
let n = 0;

const MANIFEST = `id: ID
title: Write a greeting
version: 1
target:
  docsUrl: https://docs.example.test/
difficulty: easy
timeoutSec: 60
maxSteps: 20
hosts: [api.example.test]
checks:
  - id: greeting-written
    description: hello.txt exists.
    type: fileExists
    path: hello.txt
`;

/** Makes `<root>/<id>/` with a task.yaml, prompt.md and any extra files. */
function makeTask(
  root: string,
  id: string,
  files: Record<string, string> = {},
  manifest = MANIFEST.replace("ID", id),
): string {
  const dir = join(root, id);
  mkdirSync(dir, { recursive: true });
  const all = { "task.yaml": manifest, "prompt.md": "Write hello.txt.\n", ...files };
  for (const [name, content] of Object.entries(all)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

const fresh = () => {
  const dir = join(work, `root-${n++}`);
  mkdirSync(dir);
  return dir;
};

function thrown(fn: () => unknown): ShakedownError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ShakedownError) return error;
    throw error;
  }
  throw new Error("expected a ShakedownError");
}

describe("loadTask", () => {
  it("reads the manifest, the prompt and the fixtures folder", () => {
    const dir = makeTask(fresh(), "greet", { "fixtures/package.json": "{}\n" });
    const task = loadTask(dir);
    expect(task.manifest).toMatchObject({ id: "greet", hosts: ["api.example.test"], tags: [] });
    expect(task.manifest.checks[0]).toMatchObject({ type: "fileExists", path: "hello.txt" });
    expect(task.prompt).toBe("Write hello.txt.\n");
    expect(task.fixturesDir).toBe(join(dir, "fixtures"));
    expect(task.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("has no fixtures folder when the task has none", () => {
    expect(loadTask(makeTask(fresh(), "bare")).fixturesDir).toBeUndefined();
  });

  it("hashes every file, so changing any of them changes the hash", () => {
    const root = fresh();
    const dir = makeTask(root, "greet", { "fixtures/a.txt": "one" });
    const before = loadTask(dir).hash;
    expect(loadTask(dir).hash).toBe(before);
    writeFileSync(join(dir, "fixtures/a.txt"), "two");
    expect(loadTask(dir).hash).not.toBe(before);
    writeFileSync(join(dir, "fixtures/a.txt"), "one");
    writeFileSync(join(dir, "prompt.md"), "Write hello.txt now.\n");
    expect(loadTask(dir).hash).not.toBe(before);
  });

  it("gives the line of a YAML syntax error", () => {
    const dir = makeTask(fresh(), "broken", {}, "id: broken\ntitle: [unclosed\n");
    const error = thrown(() => loadTask(dir));
    expect(error.code).toBe("INVALID_TASK");
    expect(error.message).toMatch(/task\.yaml is not valid YAML \(line \d\)/);
  });

  it("names the field when the manifest doesn't match the schema", () => {
    const dir = makeTask(
      fresh(),
      "typo",
      {},
      MANIFEST.replace("ID", "typo").replace("timeoutSec", "timeout"),
    );
    const error = thrown(() => loadTask(dir));
    expect(error.code).toBe("INVALID_TASK");
    expect(error.message).toContain("timeout");
    expect(error.hint).toContain("docs/tasks.md");
  });

  it("requires the id to match the folder name", () => {
    const dir = makeTask(fresh(), "folder", {}, MANIFEST.replace("ID", "other"));
    expect(thrown(() => loadTask(dir)).message).toMatch(
      /has id "other", but its folder is "folder"/,
    );
  });

  it("requires a prompt that isn't empty", () => {
    const dir = makeTask(fresh(), "quiet", { "prompt.md": "  \n" });
    expect(thrown(() => loadTask(dir)).message).toMatch(/prompt\.md is missing or empty/);
  });

  it("refuses symlinks, which could point outside the task", () => {
    const dir = makeTask(fresh(), "linked", { "fixtures/a.txt": "a" });
    symlinkSync("/etc/hosts", join(dir, "fixtures", "hosts"));
    expect(thrown(() => loadTask(dir)).message).toMatch(/is not a regular file or folder/);
  });

  it("reports a missing task.yaml", () => {
    const dir = join(fresh(), "nothing");
    mkdirSync(dir);
    expect(thrown(() => loadTask(dir)).message).toMatch(/task\.yaml not found/);
  });
});

describe("loadTasks", () => {
  it("loads every folder with a task.yaml, sorted by id, and skips the rest", () => {
    const root = fresh();
    makeTask(root, "zebra");
    makeTask(root, "apple");
    mkdirSync(join(root, "notes"));
    writeFileSync(join(root, "README.md"), "Tasks live here.\n");
    expect(loadTasks(root).map((t) => t.manifest.id)).toEqual(["apple", "zebra"]);
  });

  it("fails on the first invalid task rather than skipping it", () => {
    const root = fresh();
    makeTask(root, "good");
    makeTask(root, "bad", { "prompt.md": "" });
    expect(() => loadTasks(root)).toThrow(/prompt\.md is missing or empty/);
  });

  it("reports a missing folder, and a folder with no tasks", () => {
    expect(thrown(() => loadTasks(join(work, "absent"))).message).toMatch(/no tasks folder/);
    expect(thrown(() => loadTasks(fresh())).message).toMatch(/no tasks in/);
  });
});

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type PageMap, ShakedownConfigSchema } from "@shakedownhq/schemas";
import { afterEach, describe, expect, it } from "vitest";
import type { LoadedConfig } from "../config.js";
import { GENERATION_FILE, PAGES_FILE } from "../generate/generation.js";
import { writeTaskFolder } from "../generate/prove.js";
import { manifest } from "../judge/fixtures.test-helpers.js";
import { loadTask, type Task } from "../tasks.js";
import { COMMITTED_TASKS_MODEL, rebaseTask, recordCommittedTasks } from "./committed.js";

let work: string;
afterEach(() => rmSync(work, { recursive: true, force: true }));

function project(): LoadedConfig {
  work = mkdtempSync(join(tmpdir(), "shakedown-committed-"));
  return {
    path: join(work, "shakedown.config.yaml"),
    config: ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: "a/b" }] }),
    paths: { tasksDir: join(work, "tasks"), outDir: join(work, ".shakedown") },
    hash: "0".repeat(64),
  };
}

function task(loaded: LoadedConfig): Task {
  return loadTask(
    writeTaskFolder(loaded.paths.tasksDir, {
      manifest: manifest({
        id: "make-a-button",
        title: "Make a button",
        target: {
          docsUrl: "https://ui.example.test/docs/",
          llmsTxtUrl: "https://ui.example.test/llms.txt",
          openApiUrl: "https://api.example.test/openapi.json",
        },
        docsPages: ["https://ui.example.test/docs/button", "https://other.example.test/guide"],
      }),
      prompt: "Follow https://ui.example.test/docs/button to make a button.\n",
    }),
  );
}

const PREVIEW = "https://pr-7.preview.example.test/docs/";

describe("rebaseTask (ADR 0076)", () => {
  it("moves the task's docs URLs, cited pages and prompt to the preview, keeping paths", () => {
    const moved = rebaseTask(task(project()), PREVIEW);
    expect(moved.manifest.target).toEqual({
      docsUrl: "https://pr-7.preview.example.test/docs/",
      llmsTxtUrl: "https://pr-7.preview.example.test/llms.txt",
      // Another origin (the API) stays where it is.
      openApiUrl: "https://api.example.test/openapi.json",
    });
    expect(moved.manifest.docsPages).toEqual([
      "https://pr-7.preview.example.test/docs/button",
      "https://other.example.test/guide",
    ]);
    expect(moved.prompt).toBe(
      "Follow https://pr-7.preview.example.test/docs/button to make a button.\n",
    );
  });

  it("leaves a task on the same origin as it is, with its folder and hash", () => {
    const original = task(project());
    expect(rebaseTask(original, "https://ui.example.test/other/")).toBe(original);
    const moved = rebaseTask(original, PREVIEW);
    expect([moved.dir, moved.hash]).toEqual([original.dir, original.hash]);
  });
});

describe("recordCommittedTasks", () => {
  const pageMap: PageMap = {
    startUrl: PREVIEW,
    discovery: "links",
    truncated: false,
    pages: [],
    skipped: [],
  } as unknown as PageMap;

  it("reads the preview's docs with no model call, and records the tasks as a generation", async () => {
    const loaded = project();
    const read: string[] = [];
    const result = await recordCommittedTasks({
      startUrl: PREVIEW,
      loaded,
      tasks: [task(loaded)],
      readDocs: async (url) => {
        read.push(url);
        return pageMap;
      },
      now: () => new Date("2026-12-09T10:00:00Z"),
    });
    expect(read).toEqual([PREVIEW]);
    expect(result.tasks[0]?.manifest.target.docsUrl).toBe(PREVIEW);
    expect(result.generation).toMatchObject({
      model: COMMITTED_TASKS_MODEL,
      costUsd: 0,
      requested: 1,
      tasks: [
        {
          taskId: "make-a-button",
          status: "accepted",
          taskDir: join(loaded.paths.tasksDir, "make-a-button"),
        },
      ],
    });
    expect(JSON.parse(readFileSync(join(result.dir, GENERATION_FILE), "utf8"))).toEqual(
      result.generation,
    );
    // Fixes quote and patch the pages, so the page map is saved where they look.
    expect(JSON.parse(readFileSync(join(result.dir, PAGES_FILE), "utf8"))).toEqual(pageMap);
  });

  it("refuses an empty tasks folder before reading anything", async () => {
    await expect(
      recordCommittedTasks({ startUrl: PREVIEW, loaded: project(), tasks: [] }),
    ).rejects.toThrow("the tasks folder has no tasks");
  });
});

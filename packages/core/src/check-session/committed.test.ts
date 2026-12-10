import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

function project(extra: Record<string, unknown> = {}): LoadedConfig {
  work = mkdtempSync(join(tmpdir(), "shakedown-committed-"));
  return {
    path: join(work, "shakedown.config.yaml"),
    config: ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: "a/b" }],
      ...extra,
    }),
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
    const committed = task(loaded);
    mkdirSync(join(committed.dir, "fixtures"));
    writeFileSync(join(committed.dir, "fixtures", "data.json"), "{}\n");
    const tasksDir = join(work, "check", "tasks");
    const copy = join(tasksDir, "make-a-button");
    const result = await recordCommittedTasks({
      startUrl: PREVIEW,
      loaded,
      tasksDir,
      tasks: [committed],
      readDocs: async (url) => {
        read.push(url);
        return pageMap;
      },
      now: () => new Date("2026-12-09T10:00:00Z"),
    });
    expect(read).toEqual([PREVIEW]);
    // The copy is what runs: pointed at the preview, with its fixtures, and
    // where the analysis and fixes look for a check's tasks.
    expect(result.tasks[0]?.dir).toBe(copy);
    expect(loadTask(copy).manifest.target.docsUrl).toBe(PREVIEW);
    expect(loadTask(copy).prompt).toContain("https://pr-7.preview.example.test/docs/button");
    expect(readFileSync(join(copy, "fixtures", "data.json"), "utf8")).toBe("{}\n");
    // The committed task itself is untouched.
    expect(loadTask(committed.dir).manifest.target.docsUrl).toBe("https://ui.example.test/docs/");
    expect(result.generation).toMatchObject({
      model: COMMITTED_TASKS_MODEL,
      costUsd: 0,
      requested: 1,
      tasks: [
        {
          taskId: "make-a-button",
          status: "accepted",
          taskDir: copy,
        },
      ],
    });
    expect(JSON.parse(readFileSync(join(result.dir, GENERATION_FILE), "utf8"))).toEqual(
      result.generation,
    );
    // Fixes quote and patch the pages, so the page map is saved where they look.
    expect(JSON.parse(readFileSync(join(result.dir, PAGES_FILE), "utf8"))).toEqual(pageMap);
  });

  it("records what each prompt gives away that its own docs pages teach (ADR 0077)", async () => {
    const loaded = project();
    const committed = loadTask(
      writeTaskFolder(loaded.paths.tasksDir, {
        manifest: manifest({
          id: "unread-badge",
          target: { docsUrl: "https://ui.example.test/docs/" },
          docsPages: ["https://ui.example.test/docs/badge"],
        }),
        prompt: "Render a Badge with showZero and maxCount.\n",
      }),
    );
    const page = (path: string, markdown: string) => ({ url: `${PREVIEW}${path}`, markdown });
    const pages = {
      ...pageMap,
      pages: [
        // The preview serves the cited page with a trailing slash: matched by key.
        page("badge/", "# Badge\n\n| Prop |\n|---|\n| `showZero` |"),
        page("other", "Also `maxCount`."),
      ],
    } as unknown as PageMap;
    const result = await recordCommittedTasks({
      startUrl: PREVIEW,
      loaded,
      tasksDir: join(work, "check", "tasks"),
      tasks: [committed],
      readDocs: async () => pages,
    });
    expect(result.generation.tasks[0]?.promptLeaks).toEqual(["showZero"]);
  });

  it("never counts a configured secret's variable as a leak: the prompt must name it (ADR 0081)", async () => {
    const loaded = project({ secrets: [{ env: "ACME_API_KEY", hosts: ["api.example.test"] }] });
    const committed = loadTask(
      writeTaskFolder(loaded.paths.tasksDir, {
        manifest: manifest({
          id: "pay-order",
          target: { docsUrl: "https://ui.example.test/docs/" },
          docsPages: ["https://ui.example.test/docs/payments"],
        }),
        prompt: "Our key is in the ACME_API_KEY environment variable. Pay with amountMinor.\n",
      }),
    );
    const pages = {
      ...pageMap,
      pages: [
        {
          url: `${PREVIEW}payments`,
          markdown:
            '# Payments\n\n```sh\ncurl https://api.example.test/payments \\\n  -H "Authorization: Bearer $ACME_API_KEY" \\\n  -d amountMinor=1999\n```\n\nSend `amountMinor`. Put your key in `ACME_API_KEY`.',
        },
      ],
    } as unknown as PageMap;
    const result = await recordCommittedTasks({
      startUrl: PREVIEW,
      loaded,
      tasksDir: join(work, "check", "tasks"),
      tasks: [committed],
      readDocs: async () => pages,
    });
    expect(result.generation.tasks[0]?.promptLeaks).toEqual(["amountMinor"]);
  });

  it("refuses an empty tasks folder before reading anything", async () => {
    await expect(
      recordCommittedTasks({
        startUrl: PREVIEW,
        loaded: project(),
        tasksDir: "/nowhere",
        tasks: [],
      }),
    ).rejects.toThrow("the tasks folder has no tasks");
  });
});

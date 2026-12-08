import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  GenerationSchema,
  HttpUrlSchema,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedownhq/schemas";
import { writeAtomic } from "../atomic-write.js";
import type { LoadedConfig } from "../config.js";
import { readDocs } from "../docs/reader.js";
import type { GenerationResult } from "../generate/generation.js";
import {
  GENERATED_DIR,
  GENERATION_FILE,
  newGenerationId,
  PAGES_FILE,
} from "../generate/generation.js";
import type { Task } from "../tasks.js";

// Committed tasks in a check (ADR 0076): the tasks a team keeps in its
// repository, run like tests against a preview of the docs, with no model
// writing new ones. The check's record looks like any other, so the analysis,
// fixes and experiments work unchanged.

/** What a check record says wrote its tasks, when they came from the repository. */
export const COMMITTED_TASKS_MODEL = "committed";

/**
 * The task pointed at the docs at `startUrl`'s origin: its target URLs, the
 * pages it cites, and the prompt's mentions of its docs. Only URLs on the
 * task's own docs origin move, keeping their paths, so a preview deploy must
 * serve the same paths as the site the task was written for.
 */
export function rebaseTask(task: Task, startUrl: string): Task {
  const from = new URL(task.manifest.target.docsUrl).origin;
  const to = new URL(startUrl).origin;
  if (from === to) return task;
  const move = (url: string) =>
    new URL(url).origin === from ? `${to}${url.slice(from.length)}` : url;
  const { target } = task.manifest;
  return {
    ...task,
    manifest: {
      ...task.manifest,
      target: {
        ...target,
        docsUrl: move(target.docsUrl),
        ...(target.llmsTxtUrl === undefined ? {} : { llmsTxtUrl: move(target.llmsTxtUrl) }),
        ...(target.openApiUrl === undefined ? {} : { openApiUrl: move(target.openApiUrl) }),
      },
      docsPages: task.manifest.docsPages.map(move),
    },
    prompt: task.prompt.replaceAll(from, to),
  };
}

export interface RecordCommittedTasksOptions {
  startUrl: string;
  loaded: LoadedConfig;
  tasks: readonly Task[];
  maxPages?: number;
  signal?: AbortSignal;
  now?: () => Date;
  /** A stand-in for tests. */
  readDocs?: typeof readDocs;
}

/**
 * Reads the docs at `startUrl` (no model call), so fixes can quote and patch
 * the pages, and saves a generation record listing the committed tasks.
 * Returns the tasks pointed at `startUrl`.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` for no tasks, `DOCS_UNREADABLE`
 */
export async function recordCommittedTasks(
  options: RecordCommittedTasksOptions,
): Promise<GenerationResult & { tasks: Task[] }> {
  const now = options.now ?? (() => new Date());
  if (options.tasks.length === 0) {
    throw new ShakedownError("INVALID_ARGUMENT", "the tasks folder has no tasks", {
      hint: "Point --tasks-dir at a folder of task folders, e.g. ones `shakedown generate` wrote.",
    });
  }
  const startUrl = HttpUrlSchema.parse(options.startUrl);
  const startedAt = now();
  const pageMap = await (options.readDocs ?? readDocs)(startUrl, {
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const generationId = newGenerationId(new URL(pageMap.startUrl).hostname, startedAt);
  const dir = join(options.loaded.paths.outDir, GENERATED_DIR, generationId);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, PAGES_FILE), `${JSON.stringify(pageMap, null, 2)}\n`);

  const tasks = options.tasks.map((task) => rebaseTask(task, pageMap.startUrl));
  const generation = GenerationSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    generationId,
    startUrl: pageMap.startUrl,
    model: COMMITTED_TASKS_MODEL,
    requested: tasks.length,
    startedAt: startedAt.toISOString(),
    endedAt: now().toISOString(),
    costUsd: 0,
    pages: {
      read: pageMap.pages.length,
      skipped: pageMap.skipped.length,
      discovery: pageMap.discovery,
      truncated: pageMap.truncated,
    },
    tasks: tasks.map((task) => ({
      title: task.manifest.title,
      status: "accepted",
      stage: "prove",
      taskId: task.manifest.id,
      docsPages: task.manifest.docsPages,
      taskDir: task.dir,
    })),
  });
  writeAtomic(join(dir, GENERATION_FILE), `${JSON.stringify(generation, null, 2)}\n`);
  return { generation, dir, tasks };
}

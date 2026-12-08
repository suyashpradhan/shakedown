import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import {
  parseOrThrow,
  ShakedownError,
  type TaskManifest,
  TaskManifestSchema,
} from "@shakedownhq/schemas";
import { parse as parseYaml, YAMLParseError } from "yaml";
import { sha256Hex } from "./hash.js";

// A task is a folder:
//
//   <tasksDir>/<id>/
//     task.yaml     the manifest, checks included (TaskManifestSchema)
//     prompt.md     what the agent is asked to do, verbatim
//     fixtures/     optional: the files the agent starts with
//
// The folder's name must be the task's id, so a task is found where its id says.

export const TASK_FILE = "task.yaml";
export const PROMPT_FILE = "prompt.md";
export const FIXTURES_DIR = "fixtures";

export interface Task {
  dir: string;
  manifest: TaskManifest;
  /** The contents of prompt.md. */
  prompt: string;
  /** The fixtures folder, if the task has one. */
  fixturesDir?: string;
  /** SHA-256 over every file in the folder: a run records exactly which task it ran. */
  hash: string;
}

const TASK_HINT = "See the task format in docs/tasks.md.";

/**
 * Loads and validates one task folder.
 *
 * @throws ShakedownError `INVALID_TASK`
 */
export function loadTask(dir: string): Task {
  const manifestPath = join(dir, TASK_FILE);
  if (!existsSync(manifestPath)) {
    throw new ShakedownError("INVALID_TASK", `${manifestPath} not found`, { hint: TASK_HINT });
  }
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    const where =
      error instanceof YAMLParseError && error.linePos ? ` (line ${error.linePos[0].line})` : "";
    throw new ShakedownError(
      "INVALID_TASK",
      `${manifestPath} is not valid YAML${where}: ${firstLine(error)}`,
      {
        hint: TASK_HINT,
        cause: error,
      },
    );
  }
  const manifest = parseOrThrow(TaskManifestSchema, raw, {
    code: "INVALID_TASK",
    source: manifestPath,
    hint: TASK_HINT,
  });
  if (manifest.id !== basename(dir)) {
    throw new ShakedownError(
      "INVALID_TASK",
      `${manifestPath} has id "${manifest.id}", but its folder is "${basename(dir)}"`,
      { hint: "Rename the folder or the id so they match." },
    );
  }

  const promptPath = join(dir, PROMPT_FILE);
  const prompt = existsSync(promptPath) ? readFileSync(promptPath, "utf8") : "";
  if (prompt.trim() === "") {
    throw new ShakedownError("INVALID_TASK", `${promptPath} is missing or empty`, {
      hint: TASK_HINT,
    });
  }

  const fixturesDir = join(dir, FIXTURES_DIR);
  const hasFixtures = existsSync(fixturesDir) && lstatSync(fixturesDir).isDirectory();
  return {
    dir,
    manifest,
    prompt,
    ...(hasFixtures ? { fixturesDir } : {}),
    hash: hashFolder(dir),
  };
}

/**
 * Every task under `tasksDir`: each subfolder with a task.yaml, sorted by id.
 *
 * @throws ShakedownError `INVALID_TASK` for the first invalid task, or if there are none
 */
export function loadTasks(tasksDir: string): Task[] {
  if (!existsSync(tasksDir)) {
    throw new ShakedownError("INVALID_TASK", `no tasks folder at ${tasksDir}`, {
      hint: "Create it, or set tasksDir in your Shakedown config.",
    });
  }
  const tasks = readdirSync(tasksDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(tasksDir, entry.name, TASK_FILE)))
    .map((entry) => loadTask(join(tasksDir, entry.name)))
    .sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  if (tasks.length === 0) {
    throw new ShakedownError("INVALID_TASK", `no tasks in ${tasksDir}`, {
      hint: `Each task is a folder with ${TASK_FILE} and ${PROMPT_FILE}. ${TASK_HINT}`,
    });
  }
  return tasks;
}

/**
 * A hash of every file's path and contents, in sorted order. Symlinks are
 * refused, as they are when fixtures are copied into the sandbox.
 */
function hashFolder(dir: string): string {
  const parts: string[] = [];
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        walk(path);
      } else if (stat.isFile()) {
        const content = readFileSync(path);
        parts.push(
          `${relative(dir, path).split("\\").join("/")}\0${sha256Hex(content.toString("base64"))}`,
        );
      } else {
        throw new ShakedownError("INVALID_TASK", `${path} is not a regular file or folder`, {
          hint: "Task folders may contain only files and folders (no symlinks).",
        });
      }
    }
  };
  walk(dir);
  return sha256Hex(parts.join("\n"));
}

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
}

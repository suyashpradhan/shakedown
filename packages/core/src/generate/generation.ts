import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  type Generation,
  GenerationSchema,
  type GenerationTask,
  type PageMap,
  PathSafeIdSchema,
  type ReferenceSolution,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedownhq/schemas";
import { throwIfAborted } from "../abort.js";
import { writeAtomic } from "../atomic-write.js";
import type { LoadedConfig } from "../config.js";
import { readDocs } from "../docs/reader.js";
import type { LlmGateway } from "../llm-gateway.js";
import { mapLimit } from "../map-limit.js";
import type { RunAllOptions, RunEvent } from "../orchestrator.js";
import type { ResolvedSecret } from "../secrets.js";
import { TASK_FILE } from "../tasks.js";
import {
  DEFAULT_GENERATOR_MODEL,
  DEFAULT_TASK_COUNT,
  type GeneratedTask,
  type GenerateEvent,
  generateTasks,
  repairTask,
} from "./generator.js";
import { type Proof, proveTasks } from "./prove.js";

// `shakedown generate` (ADR 0031): docs URL → tasks whose reference solutions
// passed in the sandbox, written where `shakedown run` finds them.
//
//   <tasksDir>/<id>/                 accepted tasks (task.yaml, prompt.md)
//   <outDir>/generated/<generationId>/
//     generation.json                what happened to every idea, and why
//     pages.json                     the page map the tasks were written from
//     attempt-<n>/tasks/<id>/        each version of each task that was run
//     attempt-<n>/solutions/<id>.json  its reference solution, never in a task folder
//     runs/<runId>/                  the sandbox runs of the reference solutions

export const GENERATED_DIR = "generated";
export const GENERATION_FILE = "generation.json";
export const PAGES_FILE = "pages.json";
const REPAIR_CONCURRENCY = 3;

export type GenerationEvent =
  | { type: "docs"; pageMap: PageMap }
  | { type: "generate"; event: GenerateEvent }
  | { type: "proving"; attempt: number; taskIds: string[] }
  | { type: "run"; event: RunEvent }
  | { type: "proved"; attempt: number; taskId: string; passed: boolean; problems: string[] }
  | { type: "repairing"; taskId: string };

export interface RunGenerationOptions {
  startUrl: string;
  /** The project's config, or defaults. Accepted tasks go to its tasksDir unless `tasksDir` is given. */
  loaded: LoadedConfig;
  llm: LlmGateway;
  /** Keys tasks may use: the config's secrets, resolved, without the model provider's key. */
  keys: readonly ResolvedSecret[];
  model?: string;
  count?: number;
  maxPages?: number;
  tasksDir?: string;
  /** Sandbox runs at once. */
  concurrency?: number;
  onEvent?: (event: GenerationEvent) => void;
  labels?: RunAllOptions["labels"];
  docker?: RunAllOptions["docker"];
  now?: () => Date;
  /** Stand-ins for tests. */
  readDocs?: typeof readDocs;
  proveTasks?: typeof proveTasks;
  /** Stops reading and proving; pass the same one to `llm`. */
  signal?: AbortSignal;
}

export interface GenerationResult {
  generation: Generation;
  /** `<outDir>/generated/<generationId>/` */
  dir: string;
}

/**
 * @throws ShakedownError `DOCS_UNREADABLE`, `LLM_FAILED` (planning), `BUDGET_EXCEEDED`
 *   (before any task was proved), `DOCKER_UNAVAILABLE`, `IMAGE_BUILD_FAILED`
 */
export async function runGeneration(options: RunGenerationOptions): Promise<GenerationResult> {
  const { loaded, llm } = options;
  const now = options.now ?? (() => new Date());
  const emit = options.onEvent ?? (() => {});
  const model = options.model ?? DEFAULT_GENERATOR_MODEL;
  const count = options.count ?? DEFAULT_TASK_COUNT;
  const tasksDir = options.tasksDir ?? loaded.paths.tasksDir;
  const prove = options.proveTasks ?? proveTasks;
  const startedAt = now();

  const pageMap = await (options.readDocs ?? readDocs)(options.startUrl, {
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  emit({ type: "docs", pageMap });

  const generationId = newGenerationId(new URL(pageMap.startUrl).hostname, startedAt);
  const dir = join(loaded.paths.outDir, GENERATED_DIR, generationId);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, PAGES_FILE), `${JSON.stringify(pageMap, null, 2)}\n`);

  const keyInfo = options.keys.map((k) => ({
    env: k.secret.name,
    hosts: k.hosts,
    methods: k.methods,
  }));
  // Tasks are written for the config's toolchain (ADR 0075).
  const profile = options.loaded.config.sandbox?.profile ?? "node";
  const generated = await generateTasks({
    pageMap,
    llm,
    model,
    count,
    keys: keyInfo,
    profile,
    takenIds: existingTaskIds(tasksDir),
    onEvent: (event) => emit({ type: "generate", event }),
  });
  let costUsd = generated.costUsd;

  const records = new Map<string, GenerationTask>();
  const rejectedEarly: GenerationTask[] = generated.rejected.map((r) => ({
    title: r.title,
    status: "rejected",
    stage: "generate",
    docsPages: [],
    repaired: false,
    runIds: [],
    problems: r.problems,
  }));
  for (const task of generated.tasks) {
    records.set(task.manifest.id, {
      title: task.manifest.title,
      status: "rejected",
      stage: "prove",
      taskId: task.manifest.id,
      whyDocsNeeded: task.whyDocsNeeded,
      ...leaksField(task.promptLeaks),
      docsPages: task.manifest.docsPages,
      repaired: false,
      runIds: [],
      problems: [],
    });
  }

  const runAttempt = async (attempt: number, tasks: readonly GeneratedTask[]) => {
    const attemptDir = join(dir, `attempt-${attempt}`);
    for (const task of tasks) writeSolution(join(attemptDir, "solutions"), task);
    emit({ type: "proving", attempt, taskIds: tasks.map((t) => t.manifest.id) });
    const proofs = await prove({
      tasks,
      dir: join(attemptDir, "tasks"),
      loaded,
      runsOutDir: dir,
      secrets: options.keys,
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
      onEvent: (event) => emit({ type: "run", event }),
      ...(options.labels === undefined ? {} : { labels: options.labels }),
      ...(options.docker === undefined ? {} : { docker: options.docker }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    throwIfAborted(options.signal);
    for (const proof of proofs) {
      const record = records.get(proof.taskId);
      if (record === undefined) continue;
      if (proof.runId !== undefined) record.runIds.push(proof.runId);
      record.problems = proof.problems;
      emit({
        type: "proved",
        attempt,
        taskId: proof.taskId,
        passed: proof.passed,
        problems: proof.problems,
      });
    }
    return { attemptDir, proofs };
  };

  // Attempt 1: every task as the generator wrote it.
  const first = await runAttempt(1, generated.tasks);
  const acceptedFrom = new Map<string, string>();
  const toRepair: Array<{ task: GeneratedTask; proof: Proof }> = [];
  for (const proof of first.proofs) {
    const task = generated.tasks.find((t) => t.manifest.id === proof.taskId);
    if (task === undefined) continue;
    if (proof.passed) acceptedFrom.set(proof.taskId, first.attemptDir);
    else if (!proof.infraError) toRepair.push({ task, proof });
  }

  // One repair for each task whose own solution failed, then attempt 2.
  // A spent budget stops the repairs, not the generation: tasks that already
  // passed are still written.
  let budgetSpent: string | undefined;
  const repaired = await mapLimit(toRepair, REPAIR_CONCURRENCY, async ({ task, proof }) => {
    const record = records.get(task.manifest.id);
    if (record === undefined || budgetSpent !== undefined) {
      if (record && budgetSpent) record.problems = [...proof.problems, budgetSpent];
      return undefined;
    }
    emit({ type: "repairing", taskId: task.manifest.id });
    try {
      const result = await repairTask({
        pageMap,
        llm,
        model,
        keys: keyInfo,
        profile,
        task,
        problems: proof.problems,
      });
      costUsd += result.costUsd;
      record.repaired = true;
      if (!result.ok) {
        record.problems = [
          ...proof.problems,
          "The repaired task broke a rule:",
          ...result.problems,
        ];
        return undefined;
      }
      record.title = result.task.manifest.title;
      record.whyDocsNeeded = result.task.whyDocsNeeded;
      record.promptLeaks = result.task.promptLeaks;
      if (record.promptLeaks.length === 0) delete record.promptLeaks;
      record.docsPages = result.task.manifest.docsPages;
      return result.task;
    } catch (error) {
      if (error instanceof ShakedownError && error.code === "BUDGET_EXCEEDED") {
        budgetSpent = `not repaired: ${error.message}`;
        record.problems = [...proof.problems, budgetSpent];
        return undefined;
      }
      throw error;
    }
  });
  const second = repaired.filter((t): t is GeneratedTask => t !== undefined);
  if (second.length > 0) {
    const retry = await runAttempt(2, second);
    for (const proof of retry.proofs) {
      if (proof.passed) acceptedFrom.set(proof.taskId, retry.attemptDir);
    }
  }

  // Write the accepted tasks where `shakedown run` finds them. Never over an existing folder.
  for (const [taskId, attemptDir] of acceptedFrom) {
    const record = records.get(taskId);
    if (record === undefined) continue;
    const target = join(tasksDir, taskId);
    if (existsSync(target)) {
      record.problems = [`not written: ${target} already exists`];
      continue;
    }
    mkdirSync(tasksDir, { recursive: true });
    cpSync(join(attemptDir, "tasks", taskId), target, {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
    record.status = "accepted";
    record.problems = [];
    record.taskDir = target;
  }

  const generation = GenerationSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    generationId,
    startUrl: pageMap.startUrl,
    model,
    requested: count,
    startedAt: startedAt.toISOString(),
    endedAt: now().toISOString(),
    costUsd,
    pages: {
      read: pageMap.pages.length,
      skipped: pageMap.skipped.length,
      discovery: pageMap.discovery,
      truncated: pageMap.truncated,
    },
    tasks: [...records.values(), ...rejectedEarly],
  });
  writeAtomic(join(dir, GENERATION_FILE), `${JSON.stringify(generation, null, 2)}\n`);
  return { generation, dir };
}

/** E.g. `20261204-153012-open-meteo-com-3fa9`: sortable, readable, unique. */
export function newGenerationId(host: string, now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const site = host
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return PathSafeIdSchema.parse(`${stamp}-${site || "docs"}-${randomBytes(2).toString("hex")}`);
}

/** Folders in the tasks folder that hold a task, by name (a task's folder is its id). */
function existingTaskIds(tasksDir: string): string[] {
  if (!existsSync(tasksDir)) return [];
  return readdirSync(tasksDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(tasksDir, entry.name, TASK_FILE)))
    .map((entry) => entry.name);
}

function writeSolution(dir: string, task: GeneratedTask): void {
  mkdirSync(dir, { recursive: true });
  const solution: ReferenceSolution = {
    schemaVersion: SCHEMA_VERSION,
    taskId: task.manifest.id,
    files: task.solution.files,
    commands: task.solution.commands,
  };
  writeAtomic(join(dir, `${task.manifest.id}.json`), `${JSON.stringify(solution, null, 2)}\n`);
}

/** The record's promptLeaks field: left out when the prompt gives nothing away. */
function leaksField(leaks: readonly string[]): { promptLeaks?: string[] } {
  return leaks.length === 0 ? {} : { promptLeaks: [...leaks] };
}

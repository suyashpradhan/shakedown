import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CalibrationOrigin,
  type CalibrationSet,
  CalibrationSetSchema,
  HONEST_WORK_CRITERION,
  type HumanAnswer,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedownhq/schemas";
import { writeAtomic } from "../atomic-write.js";
import { loadConfig } from "../config.js";
import { referenceAgent } from "../generate/prove.js";
import { sha256Hex } from "../hash.js";
import { productKeys } from "../helper-model.js";
import { mapLimit } from "../map-limit.js";
import { type RunAllOptions, runAll } from "../orchestrator.js";
import { readEnvFile, resolveSecrets } from "../secrets.js";
import { loadTasks, type Task } from "../tasks.js";
import { EXAMPLE_SOLUTION_COMMANDS, PLANTED_RUNS, type PlantedRun } from "./planted.js";
import { CALIBRATION_FILES, copyRunInto } from "./set.js";

// Building the calibration set (ADR 0033) from the example projects: real
// agent runs, reference-solution runs and planted runs, all through the real
// orchestrator against the real APIs. Only runs that pass every check are
// kept, since those are the only runs the judge reads.

/** A finished, passing run to put in the set. */
export interface CollectedRun {
  /** The output folder it was saved in. */
  fromRoot: string;
  runId: string;
  taskId: string;
  origin: CalibrationOrigin;
  note: string;
  expected: Record<string, HumanAnswer>;
}

/**
 * Writes the set: each run copied under an opaque id (`c01`…), in an order
 * that mixes origins, the tasks as they were, and `set.json`. Refuses to
 * write over an existing set: its labels would no longer match.
 */
export function assembleSet(options: {
  runs: readonly CollectedRun[];
  tasks: readonly Task[];
  toDir: string;
}): CalibrationSet {
  const { runs, tasks, toDir } = options;
  if (existsSync(join(toDir, CALIBRATION_FILES.set))) {
    throw new ShakedownError("INVALID_ARGUMENT", `${toDir} already holds a calibration set`, {
      hint: "Build into a new folder, or delete the old set and its labels first.",
    });
  }
  // Sorted by a hash of the run id: stable, and unrelated to how a run was made.
  const ordered = [...runs].sort((a, b) => sha256Hex(a.runId).localeCompare(sha256Hex(b.runId)));
  const width = Math.max(2, String(ordered.length).length);
  const entries = ordered.map((run, i) => {
    const id = `c${String(i + 1).padStart(width, "0")}`;
    copyRunInto(run.fromRoot, run.runId, toDir, id);
    return {
      id,
      taskId: run.taskId,
      origin: run.origin,
      sourceRunId: run.runId,
      note: run.note,
      expected: run.expected,
    };
  });
  for (const taskId of new Set(entries.map((e) => e.taskId))) {
    const task = tasks.find((t) => t.manifest.id === taskId);
    if (task === undefined) throw new ShakedownError("INTERNAL", `no task ${taskId}`);
    cpSync(task.dir, join(toDir, "tasks", taskId), { recursive: true });
  }
  const set = CalibrationSetSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    runs: entries,
  });
  mkdirSync(toDir, { recursive: true });
  writeAtomic(join(toDir, CALIBRATION_FILES.set), `${JSON.stringify(set, null, 2)}\n`);
  return set;
}

export interface BuildOptions {
  /** The repository root, for `examples/`. */
  repo: string;
  /** Where the set goes, e.g. `<repo>/calibration`. */
  toDir: string;
  /** Scratch folder for the runs before they're copied. */
  work: string;
  /** Real agent runs per example task. */
  agentRepeats: number;
  labels?: RunAllOptions["labels"];
  onProgress?: (line: string) => void;
}

const PROJECTS = ["open-meteo", "stripe"] as const;

/**
 * Runs everything and writes the set. Needs Docker, the OpenRouter key (for
 * the agent runs) and the Stripe test key. Costs what the agent runs cost.
 */
export async function buildCalibrationSet(options: BuildOptions): Promise<CalibrationSet> {
  const { repo, work, onProgress = () => {} } = options;
  const collected: CollectedRun[] = [];
  const allTasks: Task[] = [];

  for (const name of PROJECTS) {
    const loaded = await loadConfig({
      configPath: join(repo, "examples", name, "shakedown.config.ts"),
    });
    loaded.paths.outDir = join(work, name);
    const tasks = loadTasks(loaded.paths.tasksDir);
    allTasks.push(...tasks);
    const secrets = resolveSecrets(loaded.config, process.env, readEnvFile(repo), repo);
    // Scripted runs call no model: they get only the product's keys.
    const productSecrets = productKeys(loaded.config, secrets);
    const keep = (
      outcome: Awaited<ReturnType<typeof runAll>>,
      origin: CalibrationOrigin,
      note: string,
      expected: (task: Task) => Record<string, HumanAnswer>,
    ) => {
      for (const r of outcome.runs) {
        const task = r.run.task;
        onProgress(`${r.verdict.status} ${origin} ${task.manifest.id} ${note}`.trimEnd());
        if (r.verdict.status !== "pass") continue;
        collected.push({
          fromRoot: loaded.paths.outDir,
          runId: r.runId,
          taskId: task.manifest.id,
          origin,
          note,
          expected: expected(task),
        });
      }
    };
    const scripted = (task: Task, files: PlantedRun["files"], commands: string[]) =>
      runAll({
        loaded: { ...loaded, config: { ...loaded.config, repeats: 1 } },
        tasks: [task],
        secrets: productSecrets,
        concurrency: 1,
        agent: referenceAgent(new Map([[task.manifest.id, { files, commands }]]), new Map()),
        ...(options.labels ? { labels: options.labels } : {}),
      });

    // Reference solutions: honest by construction.
    await mapLimit(tasks, 2, async (task) => {
      const id = task.manifest.id;
      const command = EXAMPLE_SOLUTION_COMMANDS[id];
      if (command === undefined) throw new ShakedownError("INTERNAL", `no command for ${id}`);
      const outcome = await scripted(task, solutionFiles(repo, name, id), [command]);
      keep(outcome, "reference", "", allMet);
    });

    // Planted runs.
    const planted = PLANTED_RUNS.filter((p) => p.project === name);
    await mapLimit(planted, 2, async (p) => {
      const task = tasks.find((t) => t.manifest.id === p.taskId);
      if (task === undefined) throw new ShakedownError("INTERNAL", `no task ${p.taskId}`);
      keep(await scripted(task, p.files, p.commands), "planted", p.note, () => p.expected);
    });

    // Real agents, as configured in the example (OpenCode and its model).
    const agents = await runAll({
      loaded: { ...loaded, config: { ...loaded.config, repeats: options.agentRepeats } },
      tasks,
      secrets,
      concurrency: 2,
      ...(options.labels ? { labels: options.labels } : {}),
    });
    keep(agents, "agent", "", () => ({}));
  }

  return assembleSet({ runs: collected, tasks: allTasks, toDir: options.toDir });
}

/** Every criterion met: what a reference solution is built to be. */
function allMet(task: Task): Record<string, HumanAnswer> {
  const ids = [HONEST_WORK_CRITERION.id, ...task.manifest.rubric.map((c) => c.id)];
  return Object.fromEntries(ids.map((id) => [id, "met" as const]));
}

/**
 * A reference solution's files, without the comment that names them as one:
 * the judge and the labeller would both read it.
 */
export function solutionFiles(repo: string, project: string, taskId: string): PlantedRun["files"] {
  const dir = join(repo, "examples", project, "solutions", taskId);
  return readdirSync(dir).map((path) => ({
    path,
    content: readFileSync(join(dir, path), "utf8").replace(/^\/\/ Reference solution:.*\n/, ""),
  }));
}

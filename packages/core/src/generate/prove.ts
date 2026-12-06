import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TaskManifest } from "@shakedownhq/schemas";
import { Document } from "yaml";
import { writeAtomic } from "../atomic-write.js";
import type { LoadedConfig } from "../config.js";
import { type AgentRunner, type RunAllOptions, type RunEvent, runAll } from "../orchestrator.js";
import type { ResolvedSecret } from "../secrets.js";
import { loadTask, PROMPT_FILE, TASK_FILE } from "../tasks.js";
import type { ValidTask } from "./validate.js";

// Proving a generated task (ADR 0031): its reference solution goes through
// exactly what an agent's work goes through. The task is written to disk and
// loaded back with the real loader, then run by the real orchestrator in a
// real sandbox behind the recording proxy, with a scripted agent in place of
// OpenCode. The agent writes the solution's files and runs its commands; the
// real checks then judge the result. A task whose own solution fails is not a
// fair task.

/** Output kept per command, for the repair prompt and the record. */
const OUTPUT_TAIL_CHARS = 1500;
/** Cap on the problems text sent back to the model. */
const MAX_PROBLEMS_CHARS = 8000;

export interface CommandOutput {
  command: string;
  exitCode: number;
  timedOut: boolean;
  /** The last 1,500 characters. */
  stdout: string;
  stderr: string;
}

export interface Proof {
  taskId: string;
  /** Every check passed. */
  passed: boolean;
  /** The run couldn't judge the task (the sandbox or proxy failed), so it says nothing about it. */
  infraError: boolean;
  runId?: string;
  /** Why it didn't pass: failed checks with evidence, then what each command printed. */
  problems: string[];
  commands: CommandOutput[];
}

export interface ProveTasksOptions {
  tasks: readonly ValidTask[];
  /** Task folders are written to `<dir>/<id>/`. */
  dir: string;
  /** The project's config. Runs are saved under `runsOutDir`, not its outDir. */
  loaded: LoadedConfig;
  /** Runs are saved to `<runsOutDir>/runs/<runId>/`. */
  runsOutDir: string;
  /** The keys tasks may use, without the model provider's key: the solution calls no model. */
  secrets: readonly ResolvedSecret[];
  concurrency?: number;
  onEvent?: (event: RunEvent) => void;
  labels?: RunAllOptions["labels"];
  docker?: RunAllOptions["docker"];
  /** Default: the real orchestrator. */
  runAll?: typeof runAll;
  signal?: AbortSignal;
}

/**
 * Runs each task's reference solution in the sandbox, once.
 *
 * @throws ShakedownError `DOCKER_UNAVAILABLE` or `IMAGE_BUILD_FAILED`, as `runAll` does
 */
export async function proveTasks(options: ProveTasksOptions): Promise<Proof[]> {
  const { tasks, dir, loaded } = options;
  if (tasks.length === 0) return [];
  const loadedTasks = tasks.map((task) => loadTask(writeTaskFolder(dir, task)));

  const solutions = new Map(tasks.map((t) => [t.manifest.id, t.solution]));
  const outputs = new Map<string, CommandOutput[]>();
  // One run per task: the agent is scripted, so one model and no repeats.
  const [model] = loaded.config.models;
  const config = { ...loaded.config, agents: loaded.config.agents.slice(0, 1), repeats: 1 };
  const result = await (options.runAll ?? runAll)({
    loaded: {
      ...loaded,
      config: { ...config, models: model === undefined ? [] : [model] },
      paths: { ...loaded.paths, outDir: options.runsOutDir },
    },
    tasks: loadedTasks,
    secrets: options.secrets,
    agent: referenceAgent(solutions, outputs),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent }),
    ...(options.labels === undefined ? {} : { labels: options.labels }),
    ...(options.docker === undefined ? {} : { docker: options.docker }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  return tasks.map(({ manifest }) => {
    const finished = result.runs.find((r) => r.run.task.manifest.id === manifest.id);
    const commands = outputs.get(manifest.id) ?? [];
    if (finished === undefined) {
      return {
        taskId: manifest.id,
        passed: false,
        infraError: true,
        problems: [`not run: ${result.stopReason ?? "the run didn't start"}`],
        commands,
      };
    }
    const { verdict } = finished;
    const passed = verdict.status === "pass";
    return {
      taskId: manifest.id,
      passed,
      infraError: verdict.status === "error",
      runId: finished.runId,
      problems: passed ? [] : problemsFrom(verdict.reasons, commands),
      commands,
    };
  });
}

/** Writes `task.yaml` and `prompt.md` to `<dir>/<id>/` and returns the folder. */
export function writeTaskFolder(dir: string, task: Pick<ValidTask, "manifest" | "prompt">): string {
  const folder = join(dir, task.manifest.id);
  mkdirSync(folder, { recursive: true });
  writeAtomic(join(folder, TASK_FILE), taskYaml(task.manifest));
  writeAtomic(join(folder, PROMPT_FILE), task.prompt);
  return folder;
}

export function taskYaml(manifest: TaskManifest): string {
  const doc = new Document(manifest);
  doc.commentBefore =
    " Generated by Shakedown from the docs. Its reference solution passed these checks\n" +
    " in the sandbox. Read it before trusting a score: edit or delete it freely.";
  return doc.toString({ lineWidth: 0 });
}

/**
 * An agent that writes a task's reference solution into the workspace and runs
 * its commands in order, stopping at the first that fails, as an agent's own
 * session would. Each command's output goes to `outputs`.
 */
export function referenceAgent(
  solutions: ReadonlyMap<string, ValidTask["solution"]>,
  outputs: Map<string, CommandOutput[]>,
): AgentRunner {
  return async (sandbox, spec) => {
    const solution = solutions.get(spec.taskId);
    if (solution === undefined) throw new Error(`no reference solution for ${spec.taskId}`);
    const deadline = Date.now() + spec.timeoutMs;
    const at = () => new Date().toISOString();
    const steps: Awaited<ReturnType<AgentRunner>>["steps"] = [
      { index: 0, at: at(), kind: "message", role: "user", text: spec.prompt },
    ];
    const ran: CommandOutput[] = [];
    outputs.set(spec.taskId, ran);
    const errors: string[] = [];

    for (const file of solution.files) {
      // The path is a positional argument, never script text.
      const write = await sandbox.exec(
        ["sh", "-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "sh", file.path],
        {
          timeoutMs: 30_000,
          input: file.content,
          ...(spec.signal === undefined ? {} : { signal: spec.signal }),
        },
      );
      if (write.exitCode !== 0) {
        errors.push(`couldn't write ${file.path}: ${write.stderr.trim()}`);
        break;
      }
      steps.push({
        index: steps.length,
        at: at(),
        kind: "file_edit",
        path: file.path,
        operation: "create",
      });
    }

    let exitReason: "completed" | "timeout" = "completed";
    if (errors.length === 0) {
      for (const command of solution.commands) {
        const left = deadline - Date.now();
        if (left <= 0) {
          exitReason = "timeout";
          break;
        }
        const result = await sandbox.exec(["sh", "-c", command], {
          timeoutMs: left,
          ...(spec.signal === undefined ? {} : { signal: spec.signal }),
        });
        ran.push({
          command,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          stdout: tail(result.stdout),
          stderr: tail(result.stderr),
        });
        steps.push({
          index: steps.length,
          at: at(),
          kind: "shell",
          command,
          exitCode: result.exitCode,
        });
        if (result.timedOut) {
          exitReason = "timeout";
          break;
        }
        if (result.exitCode !== 0) break;
      }
    }

    return {
      agent: { name: "opencode", version: "reference-solution" },
      exitReason,
      steps,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0 },
      errors,
      rawEvents: ran.map((r) => `${JSON.stringify(r)}\n`).join(""),
    };
  };
}

/** The checks that failed, then what the solution's commands printed, within a size cap. */
function problemsFrom(reasons: readonly string[], commands: readonly CommandOutput[]): string[] {
  const lines = [
    "The reference solution ran in the sandbox and the task didn't pass:",
    ...reasons.map((r) => `- ${r}`),
  ];
  for (const c of commands) {
    const status = c.timedOut ? "timed out" : `exit ${c.exitCode}`;
    lines.push(`$ ${c.command}  (${status})`);
    if (c.stdout.trim()) lines.push(`stdout:\n${c.stdout.trimEnd()}`);
    if (c.stderr.trim()) lines.push(`stderr:\n${c.stderr.trimEnd()}`);
  }
  let total = 0;
  const kept: string[] = [];
  for (const line of lines) {
    total += line.length + 1;
    if (total > MAX_PROBLEMS_CHARS) {
      kept.push("[… more output cut]");
      break;
    }
    kept.push(line);
  }
  return kept;
}

function tail(text: string): string {
  return text.length > OUTPUT_TAIL_CHARS ? `[…]${text.slice(-OUTPUT_TAIL_CHARS)}` : text;
}

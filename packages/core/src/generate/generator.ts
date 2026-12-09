import { type PageMap, type SandboxProfile, ShakedownError } from "@shakedownhq/schemas";
import type { LlmGateway } from "../llm-gateway.js";
import { mapLimit } from "../map-limit.js";
import {
  type KeyInfo,
  pageNumber,
  planPrompt,
  repairPrompt,
  systemPrompt,
  taskPrompt,
} from "./prompts.js";
import { uniqueIds, type ValidTask, validateTask } from "./validate.js";
import { PlanSchema, type WireTask, WireTaskSchema } from "./wire.js";

// The task generator (ADR 0030): a page map in, tasks out.
//
// 1. Plan: from an index of every page (titles, sections, a few words), the
//    model proposes `count` task ideas and the pages each one needs.
// 2. Write: for each idea, the model writes the whole task (prompt, checks,
//    reference solution) from the full text of just those pages.
// 3. Validate: code checks each task; a task with problems gets one more try
//    with the problems listed, and is rejected with them if it still fails.

export const DEFAULT_GENERATOR_MODEL = "anthropic/claude-sonnet-5.5";
export const DEFAULT_TASK_COUNT = 6;
export const MAX_TASK_COUNT = 20;
const DEFAULT_CONCURRENCY = 3;
const PLAN_MAX_OUTPUT_TOKENS = 4000;
const TASK_MAX_OUTPUT_TOKENS = 10_000;

export interface GenerateTasksOptions {
  pageMap: PageMap;
  llm: LlmGateway;
  /** OpenRouter model id. Default `anthropic/claude-sonnet-5.5`. */
  model?: string;
  /** Tasks to aim for. Default 6. Fewer may come back: see `rejected`. */
  count?: number;
  /** API keys the agent will have, by variable name and hosts. Default none. */
  keys?: readonly KeyInfo[];
  /** The sandbox the tasks run in (ADR 0075). Default `node`. */
  profile?: SandboxProfile;
  /** Task-writing calls at once. Default 3. */
  concurrency?: number;
  /** Ids already in use (tasks on disk); a generated task never takes one. */
  takenIds?: Iterable<string>;
  onEvent?: (event: GenerateEvent) => void;
}

/** How a task was written, so it can be sent back for a repair. */
export interface TaskDraft {
  idea: { title: string; summary: string };
  /** Page ids (`P3`) the task was written from. */
  pageIds: string[];
  /** The model's accepted answer. */
  answer: WireTask;
}

/** A generated task, plus how it was written. */
export interface GeneratedTask extends ValidTask {
  draft: TaskDraft;
}

export type GenerateEvent =
  | { type: "planned"; ideas: string[] }
  | {
      type: "accepted";
      title: string;
      attempts: number;
      /** Names the prompt still gives away (ADR 0077); empty when none. */
      promptLeaks: string[];
    }
  | { type: "rejected"; title: string; problems: string[] };

export interface RejectedTask {
  title: string;
  problems: string[];
}

export interface GenerateTasksResult {
  tasks: GeneratedTask[];
  rejected: RejectedTask[];
  /** What this generation's model calls cost; cached answers cost nothing. */
  costUsd: number;
}

/**
 * @throws ShakedownError `INVALID_ARGUMENT` for a count out of range
 * @throws ShakedownError `BUDGET_EXCEEDED`, or `LLM_FAILED` if planning fails
 */
export async function generateTasks(options: GenerateTasksOptions): Promise<GenerateTasksResult> {
  const { pageMap, llm } = options;
  const model = options.model ?? DEFAULT_GENERATOR_MODEL;
  const count = options.count ?? DEFAULT_TASK_COUNT;
  if (!Number.isInteger(count) || count < 1 || count > MAX_TASK_COUNT) {
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `the number of tasks must be a whole number from 1 to ${MAX_TASK_COUNT}, got ${count}`,
    );
  }
  const keys = options.keys ?? [];
  const profile = options.profile ?? "node";
  const system = systemPrompt(keys, profile);
  const emit = options.onEvent ?? (() => {});
  let costUsd = 0;

  const plan = await llm.generateObject({
    purpose: "planning tasks",
    model,
    system,
    prompt: planPrompt(pageMap, count),
    schema: PlanSchema,
    schemaName: "task_plan",
    maxOutputTokens: PLAN_MAX_OUTPUT_TOKENS,
  });
  costUsd += plan.usage.costUsd;
  const ideas = plan.object.ideas.slice(0, count);
  emit({ type: "planned", ideas: ideas.map((idea) => idea.title) });

  type Outcome = { task: GeneratedTask } | { rejected: RejectedTask };
  const outcomes = await mapLimit(
    ideas,
    options.concurrency ?? DEFAULT_CONCURRENCY,
    async (idea) => {
      const reject = (problems: string[]): Outcome => {
        emit({ type: "rejected", title: idea.title, problems });
        return { rejected: { title: idea.title, problems } };
      };
      const pageIds = idea.pages.filter((id) => pageMap.pages[pageNumber(id) ?? -1] !== undefined);
      if (pageIds.length === 0) {
        return reject(["the plan named no pages from the docs for this task"]);
      }
      const prompt = taskPrompt(pageMap, idea, pageIds);
      const context = { idea: { title: idea.title, summary: idea.summary }, pageIds };

      const accept = (task: GeneratedTask, attempts: number): Outcome => {
        emit({ type: "accepted", title: idea.title, attempts, promptLeaks: task.promptLeaks });
        return { task };
      };

      // Two tries. A valid task whose prompt gives away what the docs teach
      // (ADR 0077) uses the second try on that alone, and is kept if the
      // repair breaks a rule or leaks more: a valid task is never lost to it.
      let request = prompt;
      let problems: string[] = [];
      let leaky: GeneratedTask | undefined;
      for (let attempt = 1; attempt <= 2; attempt++) {
        const written = await writeTask(
          llm,
          model,
          system,
          request,
          `writing task "${idea.title}"`,
        );
        if (!written.ok) return leaky ? accept(leaky, 1) : reject(written.problems);
        costUsd += written.costUsd;
        const validated = validateTask(written.answer, pageMap, keys, profile);
        if (validated.ok) {
          const task = { ...validated.task, draft: { ...context, answer: written.answer } };
          if (leaky !== undefined && task.promptLeaks.length > leaky.promptLeaks.length) {
            return accept(leaky, 1);
          }
          if (task.promptLeaks.length === 0 || attempt === 2) return accept(task, attempt);
          leaky = task;
          request = repairPrompt(prompt, written.answer, [leakProblem(task.promptLeaks)]);
          continue;
        }
        if (leaky !== undefined) return accept(leaky, 1);
        problems = validated.problems;
        request = repairPrompt(prompt, written.answer, problems);
      }
      return reject(problems);
    },
  );

  return {
    tasks: uniqueIds(
      outcomes.flatMap((o) => ("task" in o ? [o.task] : [])),
      options.takenIds,
    ),
    rejected: outcomes.flatMap((o) => ("rejected" in o ? [o.rejected] : [])),
    costUsd,
  };
}

export interface RepairTaskOptions {
  pageMap: PageMap;
  llm: LlmGateway;
  model?: string;
  keys?: readonly KeyInfo[];
  profile?: SandboxProfile;
  task: GeneratedTask;
  /** What went wrong, e.g. the checks the reference solution failed and its output. */
  problems: readonly string[];
}

export type RepairResult =
  | { ok: true; task: GeneratedTask; costUsd: number }
  | { ok: false; problems: string[]; costUsd: number };

/**
 * One more try at a task that failed after it was accepted, typically because
 * its reference solution failed its own checks in the sandbox. The model gets
 * the same pages and its earlier answer, plus the problems. The task keeps its
 * id. The result is validated like a new task, with no further retry.
 *
 * @throws ShakedownError `BUDGET_EXCEEDED`
 */
export async function repairTask(options: RepairTaskOptions): Promise<RepairResult> {
  const { pageMap, llm, task } = options;
  const model = options.model ?? DEFAULT_GENERATOR_MODEL;
  const keys = options.keys ?? [];
  const profile = options.profile ?? "node";
  const { idea, pageIds, answer } = task.draft;
  const request = repairPrompt(taskPrompt(pageMap, idea, pageIds), answer, options.problems);
  const purpose = `repairing task "${idea.title}"`;
  const written = await writeTask(llm, model, systemPrompt(keys, profile), request, purpose);
  if (!written.ok) return { ok: false, problems: written.problems, costUsd: 0 };
  const validated = validateTask(written.answer, pageMap, keys, profile);
  if (!validated.ok) return { ok: false, problems: validated.problems, costUsd: written.costUsd };
  return {
    ok: true,
    task: {
      ...validated.task,
      manifest: { ...validated.task.manifest, id: task.manifest.id },
      draft: { idea, pageIds, answer: written.answer },
    },
    costUsd: written.costUsd,
  };
}

/** The repair request for a prompt that names what the docs should teach (ADR 0077). */
export function leakProblem(names: readonly string[]): string {
  const list = names.map((n) => `"${n}"`).join(", ");
  return `prompt: it names ${list}, which whyDocsNeeded says only the docs teach. The agent must find ${names.length === 1 ? "it" : "them"} in the docs, so describe what the developer wants in their own words instead, and use plain labels in output formats. Change any check or reference-solution output that relied on the name, so every check still passes.`;
}

type Written = { ok: true; answer: WireTask; costUsd: number } | { ok: false; problems: string[] };

/** One task-writing call. A failed call loses this task; a spent budget stops everything. */
async function writeTask(
  llm: LlmGateway,
  model: string,
  system: string,
  prompt: string,
  purpose: string,
): Promise<Written> {
  try {
    const result = await llm.generateObject({
      purpose,
      model,
      system,
      prompt,
      schema: WireTaskSchema,
      schemaName: "task",
      maxOutputTokens: TASK_MAX_OUTPUT_TOKENS,
    });
    return { ok: true, answer: result.object, costUsd: result.usage.costUsd };
  } catch (error) {
    if (error instanceof ShakedownError && error.code === "LLM_FAILED") {
      return { ok: false, problems: [error.message] };
    }
    throw error;
  }
}

import { type PageMap, ShakedownError } from "@shakedown-dev/schemas";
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
import { type GeneratedTask, uniqueIds, validateTask } from "./validate.js";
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
  /** Task-writing calls at once. Default 3. */
  concurrency?: number;
  onEvent?: (event: GenerateEvent) => void;
}

export type GenerateEvent =
  | { type: "planned"; ideas: string[] }
  | { type: "accepted"; title: string; attempts: number }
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
  const system = systemPrompt(keys);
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
      let request = prompt;
      let problems: string[] = [];
      for (let attempt = 1; attempt <= 2; attempt++) {
        let answer: WireTask;
        try {
          const result = await llm.generateObject({
            purpose: `writing task "${idea.title}"`,
            model,
            system,
            prompt: request,
            schema: WireTaskSchema,
            schemaName: "task",
            maxOutputTokens: TASK_MAX_OUTPUT_TOKENS,
          });
          costUsd += result.usage.costUsd;
          answer = result.object;
        } catch (error) {
          // One task's failed call loses that task; the budget running out stops everything.
          if (error instanceof ShakedownError && error.code === "LLM_FAILED") {
            return reject([error.message]);
          }
          throw error;
        }
        const validated = validateTask(answer, pageMap, keys);
        if (validated.ok) {
          emit({ type: "accepted", title: idea.title, attempts: attempt });
          return { task: validated.task };
        }
        problems = validated.problems;
        request = repairPrompt(prompt, answer, problems);
      }
      return reject(problems);
    },
  );

  return {
    tasks: uniqueIds(outcomes.flatMap((o) => ("task" in o ? [o.task] : []))),
    rejected: outcomes.flatMap((o) => ("rejected" in o ? [o.rejected] : [])),
    costUsd,
  };
}

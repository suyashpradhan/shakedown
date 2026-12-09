import { existsSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type CheckSpec,
  type Generation,
  type GenerationReview,
  GenerationReviewSchema,
  GenerationSchema,
  type GenerationTask,
  parseOrThrow,
  type ReferenceSolution,
  ReferenceSolutionSchema,
  SCHEMA_VERSION,
  ShakedownError,
  type TaskReview,
} from "@shakedownhq/schemas";
import { writeAtomic } from "../atomic-write.js";
import { readJsonFile } from "../json-file.js";
import { findPromptLeaks, namesFromWhyDocsNeeded, type PromptLeak } from "../prompt-leaks.js";
import { loadTask, TASK_FILE, type Task } from "../tasks.js";
import { GENERATED_DIR, GENERATION_FILE } from "./generation.js";

// `shakedown review` (ADR 0035): a person reads each task a generation wrote,
// with what the record and the reference solution say about it, and keeps or
// deletes it. Decisions go to `review.json` beside `generation.json`, saved
// after every task.

export const REVIEW_FILE = "review.json";
/** Characters of each reference-solution file shown; the rest is cut and marked. */
const MAX_FILE_CHARS = 4000;

export interface ReviewIo {
  /** One line of input; `undefined` when input has ended (Ctrl+D). */
  ask: (question: string) => Promise<string | undefined>;
  print: (text: string) => void;
}

export interface ReviewOptions {
  /** The generation's folder: `<outDir>/generated/<generationId>/`. */
  dir: string;
  io: ReviewIo;
  /** Go through tasks that were already reviewed too. */
  again?: boolean;
  now?: () => Date;
}

export interface ReviewOutcome {
  kept: number;
  deleted: number;
  /** Accepted tasks whose folder is still there and that have no decision. */
  remaining: number;
  /** Accepted tasks whose folder is gone (deleted or moved by hand). */
  missing: string[];
  /** The person quit before the end. */
  stopped: boolean;
}

/**
 * The folder of generation `id`, or of the newest generation when `id` is
 * left out. Ids start with their UTC time, so the newest sorts last.
 */
export function findGeneration(outDir: string, id?: string): string {
  const root = join(outDir, GENERATED_DIR);
  const hint = "Generate tasks first: shakedown generate <url> (or shakedown check <url>).";
  if (id !== undefined) {
    const dir = join(root, basename(id));
    if (!existsSync(join(dir, GENERATION_FILE))) {
      throw new ShakedownError("INVALID_ARGUMENT", `no generation ${id} in ${root}`, { hint });
    }
    return dir;
  }
  const ids = existsSync(root)
    ? readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && existsSync(join(root, e.name, GENERATION_FILE)))
        .map((e) => e.name)
        .sort()
    : [];
  const newest = ids.at(-1);
  if (newest === undefined) {
    throw new ShakedownError("INVALID_ARGUMENT", `no generated tasks in ${outDir}`, { hint });
  }
  return join(root, newest);
}

export function readGeneration(dir: string): Generation {
  const path = join(dir, GENERATION_FILE);
  return parseOrThrow(GenerationSchema, readJson(path), { code: "RUN_UNREADABLE", source: path });
}

/** The decisions so far; none before the first review. */
export function readReview(dir: string): GenerationReview {
  const path = join(dir, REVIEW_FILE);
  if (!existsSync(path)) return { schemaVersion: SCHEMA_VERSION, reviews: [] };
  return parseOrThrow(GenerationReviewSchema, readJson(path), {
    code: "RUN_UNREADABLE",
    source: path,
  });
}

/** The reference solution that passed: the one from the latest attempt that ran the task. */
export function solutionFor(dir: string, taskId: string): ReferenceSolution | undefined {
  const attempts = readdirSync(dir)
    .map((name) => /^attempt-(\d+)$/.exec(name))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .sort((a, b) => b - a);
  for (const attempt of attempts) {
    const path = join(dir, `attempt-${attempt}`, "solutions", `${taskId}.json`);
    if (existsSync(path)) {
      return parseOrThrow(ReferenceSolutionSchema, readJson(path), {
        code: "RUN_UNREADABLE",
        source: path,
      });
    }
  }
  return undefined;
}

const ANSWERS: Record<string, "keep" | "delete" | "skip" | "quit"> = {
  k: "keep",
  keep: "keep",
  d: "delete",
  delete: "delete",
  s: "skip",
  skip: "skip",
  q: "quit",
  quit: "quit",
};

/** Asks about each accepted task and saves the decisions after every one. */
export async function reviewTasks(options: ReviewOptions): Promise<ReviewOutcome> {
  const { dir, io } = options;
  const now = options.now ?? (() => new Date());
  const generation = readGeneration(dir);
  const review = readReview(dir);
  const decided = (id: string) => review.reviews.some((r) => r.taskId === id);

  const accepted = generation.tasks.filter(
    (t): t is GenerationTask & { taskId: string; taskDir: string } =>
      t.status === "accepted" && t.taskId !== undefined && t.taskDir !== undefined,
  );
  const present = accepted.filter((t) => isTaskFolder(t.taskDir, t.taskId));
  const missing = accepted.filter((t) => !present.includes(t)).map((t) => t.taskId);
  const todo = present.filter((t) => options.again === true || !decided(t.taskId));
  const remaining = () =>
    present.filter((t) => !decided(t.taskId) && isTaskFolder(t.taskDir, t.taskId)).length;

  let kept = 0;
  let deleted = 0;
  for (const [i, record] of todo.entries()) {
    const task = loadTask(record.taskDir);
    io.print(
      `\n━━━ Task ${record.taskId} (${i + 1} of ${todo.length})\n` +
        describeTask(task, record, solutionFor(dir, record.taskId)),
    );
    const decision = await askDecision(io);
    if (decision === "quit")
      return { kept, deleted, remaining: remaining(), missing, stopped: true };
    if (decision === "skip") continue;
    const note = (await io.ask("  Note (Enter for none): "))?.trim() ?? "";
    if (decision === "delete") {
      rmSync(record.taskDir, { recursive: true });
      deleted++;
    } else {
      kept++;
    }
    const entry: TaskReview = {
      taskId: record.taskId,
      decision,
      ...(note === "" ? {} : { note }),
      reviewedAt: now().toISOString(),
    };
    review.reviews = [...review.reviews.filter((r) => r.taskId !== record.taskId), entry];
    writeAtomic(
      join(dir, REVIEW_FILE),
      `${JSON.stringify(GenerationReviewSchema.parse(review), null, 2)}\n`,
    );
  }
  return { kept, deleted, remaining: remaining(), missing, stopped: false };
}

/**
 * Only a folder named after the task with a task.yaml in it counts, so a
 * damaged record can never point `delete` at anything else.
 */
function isTaskFolder(dir: string, taskId: string): boolean {
  return basename(dir) === taskId && existsSync(join(dir, TASK_FILE));
}

/** Everything a reviewer needs on one screen, in reading order. */
export function describeTask(
  task: Task,
  record: GenerationTask,
  solution: ReferenceSolution | undefined,
): string {
  const { manifest } = task;
  const lines = [
    `${manifest.title} · ${manifest.difficulty}`,
    `Folder: ${task.dir}`,
    "",
    "Prompt (what the agent is asked):",
    indent(task.prompt.trimEnd()),
    "",
    ...leakLines(task.prompt, record.whyDocsNeeded),
    "Checks:",
    ...manifest.checks.map(
      (check) => `  - ${check.id}: ${check.description}\n    ${checkDetail(check)}`,
    ),
  ];
  if (manifest.rubric.length > 0) {
    lines.push("", "Rubric (for the judge):");
    lines.push(...manifest.rubric.map((r) => `  - ${r.id}: ${r.criterion}`));
  }
  lines.push(
    "",
    `Why the docs are needed: ${record.whyDocsNeeded ?? "not recorded"}`,
    "Docs pages it relies on:",
    ...(manifest.docsPages.length > 0
      ? manifest.docsPages.map((url) => `  ${url}`)
      : ["  none recorded"]),
    `Hosts the agent may call: ${manifest.hosts.join(", ") || "none"}`,
    "",
  );
  const proof = `${record.runIds.at(-1) ?? "no run recorded"}${record.repaired ? ", after one repair" : ""}`;
  if (solution === undefined) {
    lines.push(`Reference solution: not found (passed in run ${proof})`);
  } else {
    lines.push(`Reference solution (passed every check in run ${proof}):`);
    for (const file of solution.files) {
      const cut = file.content.length > MAX_FILE_CHARS;
      lines.push(
        `  ${file.path}:`,
        indent(file.content.slice(0, MAX_FILE_CHARS).trimEnd(), "    "),
        ...(cut ? [`    … (${file.content.length - MAX_FILE_CHARS} more characters)`] : []),
      );
    }
    lines.push("  Commands:", ...solution.commands.map((c) => `    $ ${c}`));
  }
  return `${lines.join("\n")}\n\n`;
}

/**
 * What the prompt gives away that whyDocsNeeded says only the docs teach
 * (ADR 0077): code-shaped names first, then plain words, which may just be
 * English. Nothing when it gives nothing away.
 */
export function leakLines(prompt: string, whyDocsNeeded: string | undefined): string[] {
  if (whyDocsNeeded === undefined) return [];
  const leaks = findPromptLeaks(prompt, namesFromWhyDocsNeeded(whyDocsNeeded));
  const names = (kind: PromptLeak["kind"]) =>
    leaks
      .filter((l) => l.kind === kind)
      .map((l) => l.name)
      .join(", ");
  const lines: string[] = [];
  if (names("identifier") !== "") {
    lines.push(
      `⚠ The prompt names what the docs should teach: ${names("identifier")}. The agent doesn't need the docs for ${leaks.filter((l) => l.kind === "identifier").length === 1 ? "it" : "them"}, so a docs change there can't fail this task. Edit prompt.md to describe the goal instead, unless a developer would already know ${leaks.filter((l) => l.kind === "identifier").length === 1 ? "the name" : "the names"}.`,
    );
  }
  if (names("word") !== "") {
    lines.push(
      `? The prompt uses words the docs define: ${names("word")}. Fine if it's plain English; a giveaway if it's the API's name for the thing.`,
    );
  }
  return lines.length === 0 ? [] : [...lines, ""];
}

function checkDetail(check: CheckSpec): string {
  switch (check.type) {
    case "fileExists":
      return `file ${check.path} exists`;
    case "fileContains":
      return `file ${check.path} contains ${check.regex ? "/" : '"'}${check.pattern}${check.regex ? "/" : '"'}`;
    case "commandSucceeds":
      return `$ ${check.command} exits 0`;
    case "commandOutputMatches":
      return `$ ${check.command} → ${check.stream} matches /${check.pattern}/`;
    case "httpRequestMade":
      return (
        `a ${check.method?.toUpperCase() ?? "request"} to ${check.host}` +
        (check.pathPattern === undefined ? "" : ` with path matching /${check.pathPattern}/`) +
        (check.status === undefined ? "" : `, status ${check.status}`)
      );
    case "noHttpErrorsFrom":
      return `no request to ${check.host} got a 4xx/5xx or failed`;
  }
}

async function askDecision(io: ReviewIo): Promise<"keep" | "delete" | "skip" | "quit"> {
  for (;;) {
    const line = await io.ask("  Keep, delete, skip or quit? [k/d/s/q] ");
    if (line === undefined) return "quit";
    const answer = ANSWERS[line.trim().toLowerCase()];
    if (answer !== undefined) return answer;
    io.print("  Type k, d, s or q.\n");
  }
}

function indent(text: string, prefix = "  "): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? "" : `${prefix}${line}`))
    .join("\n");
}

function readJson(path: string): unknown {
  return readJsonFile(path);
}

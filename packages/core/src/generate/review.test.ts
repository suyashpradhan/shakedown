import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Generation,
  GenerationReviewSchema,
  type GenerationTask,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedownhq/schemas";
import { afterEach, describe, expect, it } from "vitest";
import { manifest } from "../judge/fixtures.test-helpers.js";
import { writeTaskFolder } from "./prove.js";
import {
  findGeneration,
  leakLines,
  type ReviewIo,
  readReview,
  reviewTasks,
  solutionFor,
} from "./review.js";

// `shakedown review` with scripted answers: a generation folder as
// `runGeneration` leaves it, with tasks written to a tasks folder and
// reference solutions kept per attempt.

let work: string;
afterEach(() => rmSync(work, { recursive: true, force: true }));

const ID = "20261204-120000-open-meteo-test-ab12";

function solution(taskId: string, marker: string) {
  return {
    schemaVersion: SCHEMA_VERSION,
    taskId,
    files: [{ path: "index.js", content: `// ${marker}\nconsole.log("Berlin: 1 °C");\n` }],
    commands: ["node index.js"],
  };
}

/** A generation with two accepted tasks (beta repaired) and one rejected idea. */
function generation(): { dir: string; tasksDir: string } {
  work = mkdtempSync(join(tmpdir(), "shakedown-review-"));
  const outDir = join(work, ".shakedown");
  const dir = join(outDir, "generated", ID);
  const tasksDir = join(work, "tasks");
  const record = (taskId: string, extra: Partial<GenerationTask> = {}): GenerationTask => ({
    title: `Title of ${taskId}`,
    status: "accepted",
    stage: "prove",
    taskId,
    whyDocsNeeded: `${taskId} needs the current= parameter.`,
    docsPages: ["https://open-meteo.test/en/docs"],
    repaired: false,
    runIds: [`20261204-121000-${taskId}-r0-ab12`],
    problems: [],
    taskDir: writeTaskFolder(tasksDir, {
      manifest: manifest({
        id: taskId,
        title: `Title of ${taskId}`,
        docsPages: ["https://open-meteo.test/en/docs"],
      }),
      prompt: `Write index.js for ${taskId}.\n`,
    }),
    ...extra,
  });
  const gen: Generation = {
    schemaVersion: SCHEMA_VERSION,
    generationId: ID,
    startUrl: "https://open-meteo.test/en/docs",
    model: "anthropic/claude-sonnet-5.5",
    requested: 3,
    startedAt: "2026-12-04T12:00:00.000Z",
    endedAt: "2026-12-04T12:05:00.000Z",
    costUsd: 0.1,
    pages: { read: 2, skipped: 0, discovery: "links", truncated: false },
    tasks: [
      record("alpha"),
      record("beta", { repaired: true }),
      {
        title: "Dropped",
        status: "rejected",
        stage: "prove",
        taskId: "gamma",
        docsPages: [],
        repaired: true,
        runIds: [],
        problems: ["- Failed: prints"],
        // Even if a rejected entry names a real task folder, it's never offered.
        taskDir: writeTaskFolder(tasksDir, {
          manifest: manifest({ id: "gamma" }),
          prompt: "Someone's own task.\n",
        }),
      },
    ],
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "generation.json"), JSON.stringify(gen));
  for (const [attempt, taskId, marker] of [
    [1, "alpha", "alpha first try"],
    [1, "beta", "beta first try"],
    [2, "beta", "beta repaired"],
  ] as const) {
    const folder = join(dir, `attempt-${attempt}`, "solutions");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${taskId}.json`), JSON.stringify(solution(taskId, marker)));
  }
  return { dir, tasksDir };
}

/** Answers questions in order; records what was printed and asked. */
function scripted(answers: string[]): ReviewIo & { printed: string[]; asked: string[] } {
  const queue = [...answers];
  const printed: string[] = [];
  const asked: string[] = [];
  return {
    printed,
    asked,
    print: (text) => printed.push(text),
    ask: async (question) => {
      asked.push(question);
      return queue.shift();
    },
  };
}

describe("findGeneration", () => {
  it("finds the newest generation, or the one named, and refuses anything else", () => {
    const { dir } = generation();
    const root = join(work, ".shakedown", "generated");
    const older = join(root, "20261201-090000-older-test-0000");
    mkdirSync(older);
    writeFileSync(join(older, "generation.json"), "{}");
    mkdirSync(join(root, "20261209-000000-no-record-0000")); // no generation.json: not one
    const outDir = join(work, ".shakedown");

    expect(findGeneration(outDir)).toBe(dir);
    expect(findGeneration(outDir, "20261201-090000-older-test-0000")).toBe(older);
    expect(() => findGeneration(outDir, "nope")).toThrow(ShakedownError);
    // A path can't reach a generation record outside the generated folder.
    const outside = join(work, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "generation.json"), "{}");
    expect(() => findGeneration(outDir, "../../outside")).toThrow(/no generation/);
    expect(() => findGeneration(join(work, "elsewhere"))).toThrow(/no generated tasks/);
  });
});

describe("solutionFor", () => {
  it("takes the solution from the latest attempt that ran the task", () => {
    const { dir } = generation();
    expect(solutionFor(dir, "beta")?.files[0]?.content).toContain("beta repaired");
    expect(solutionFor(dir, "alpha")?.files[0]?.content).toContain("alpha first try");
    expect(solutionFor(dir, "gamma")).toBeUndefined();
  });
});

describe("reviewTasks", () => {
  it("shows each task with its checks, why it needs the docs and the solution that passed", async () => {
    const { dir, tasksDir } = generation();
    const io = scripted(["k", "", "s"]);
    await reviewTasks({ dir, io });
    const alpha = io.printed[0] ?? "";
    expect(alpha).toContain("━━━ Task alpha (1 of 2)");
    expect(alpha).toContain(`Folder: ${join(tasksDir, "alpha")}`);
    expect(alpha).toContain("  Write index.js for alpha.");
    expect(alpha).toContain("  - prints-temperature: It prints the temperature.");
    expect(alpha).toContain("$ node index.js → stdout matches /^Berlin: -?\\d+(\\.\\d+)? °C$/");
    expect(alpha).toContain("Why the docs are needed: alpha needs the current= parameter.");
    expect(alpha).toContain("  https://open-meteo.test/en/docs");
    expect(alpha).toContain("Hosts the agent may call: api.open-meteo.test");
    expect(alpha).toContain(
      "Reference solution (passed every check in run 20261204-121000-alpha-r0-ab12):",
    );
    expect(alpha).toContain("    // alpha first try");
    expect(alpha).toContain("    $ node index.js");
    expect(io.printed[1]).toContain(
      "passed every check in run 20261204-121000-beta-r0-ab12, after one repair",
    );
    expect(io.printed[1]).toContain("// beta repaired");
    // The rejected idea isn't offered, and these prompts give nothing away.
    expect(io.printed.join("")).not.toContain("gamma");
    expect(io.printed.join("")).not.toMatch(/⚠|\? The prompt/);
  });

  it("keeps or deletes each task, with a note, and saves after every one", async () => {
    const { dir, tasksDir } = generation();
    const io = scripted(["k", "fair task", "d", ""]);
    const outcome = await reviewTasks({ dir, io, now: () => new Date("2026-12-04T13:00:00Z") });

    expect(outcome).toEqual({ kept: 1, deleted: 1, remaining: 0, missing: [], stopped: false });
    expect(existsSync(join(tasksDir, "alpha"))).toBe(true);
    expect(existsSync(join(tasksDir, "beta"))).toBe(false);
    expect(
      GenerationReviewSchema.parse(JSON.parse(readFileSync(join(dir, "review.json"), "utf8"))),
    ).toEqual({
      schemaVersion: SCHEMA_VERSION,
      reviews: [
        {
          taskId: "alpha",
          decision: "keep",
          note: "fair task",
          reviewedAt: "2026-12-04T13:00:00.000Z",
        },
        { taskId: "beta", decision: "delete", reviewedAt: "2026-12-04T13:00:00.000Z" },
      ],
    });
  });

  it("keeps decisions made before quitting, and carries on from there next time", async () => {
    const { dir } = generation();
    const first = await reviewTasks({ dir, io: scripted(["k", "", "q"]) });
    expect(first).toMatchObject({ kept: 1, remaining: 1, stopped: true });
    expect(readReview(dir).reviews.map((r) => r.taskId)).toEqual(["alpha"]);

    const second = scripted(["k", ""]);
    expect(await reviewTasks({ dir, io: second })).toMatchObject({ kept: 1, remaining: 0 });
    expect(second.printed[0]).toContain("━━━ Task beta (1 of 1)");

    // Ctrl+D stops like q; --again goes through reviewed tasks too.
    const again = scripted([]);
    expect(await reviewTasks({ dir, io: again, again: true })).toMatchObject({ stopped: true });
    expect(again.printed[0]).toContain("━━━ Task alpha (1 of 2)");
  });

  it("asks again after an answer it doesn't understand, and records nothing for a skip", async () => {
    const { dir, tasksDir } = generation();
    const io = scripted(["yes", "s", "s"]);
    expect(await reviewTasks({ dir, io })).toEqual({
      kept: 0,
      deleted: 0,
      remaining: 2,
      missing: [],
      stopped: false,
    });
    expect(io.printed).toContain("  Type k, d, s or q.\n");
    expect(existsSync(join(dir, "review.json"))).toBe(false);
    expect(existsSync(join(tasksDir, "alpha"))).toBe(true);
  });

  it("lists tasks whose folder is gone, and never deletes a folder that isn't the task's", async () => {
    const { dir, tasksDir } = generation();
    rmSync(join(tasksDir, "alpha"), { recursive: true });
    // A damaged record pointing beta's entry at another folder.
    const record = JSON.parse(readFileSync(join(dir, "generation.json"), "utf8")) as Generation;
    const other = join(work, "precious");
    mkdirSync(other);
    writeFileSync(join(other, "task.yaml"), "keep me");
    const beta = record.tasks[1];
    if (beta === undefined) throw new Error("fixture changed");
    beta.taskDir = other;
    writeFileSync(join(dir, "generation.json"), JSON.stringify(record));

    const io = scripted(["d", ""]);
    expect(await reviewTasks({ dir, io })).toEqual({
      kept: 0,
      deleted: 0,
      remaining: 0,
      missing: ["alpha", "beta"],
      stopped: false,
    });
    expect(io.asked).toEqual([]);
    expect(readFileSync(join(other, "task.yaml"), "utf8")).toBe("keep me");
  });
});

describe("leakLines (ADR 0077)", () => {
  const WHY =
    "The Badge props (`count`, showZero, `tone` with a data-tone attribute) are documented.";

  it("warns about code-shaped names, and asks about plain words", () => {
    const prompt = "Render a Badge with showZero, the danger tone and its data-tone.";
    const [warn, ask, blank] = leakLines(prompt, WHY);
    expect(warn).toBe(
      "⚠ The prompt names what the docs should teach: showZero, data-tone. The agent doesn't need the docs for them, so a docs change there can't fail this task. Edit prompt.md to describe the goal instead, unless a developer would already know the names.",
    );
    expect(ask).toBe(
      "? The prompt uses words the docs define: tone. Fine if it's plain English; a giveaway if it's the API's name for the thing.",
    );
    expect(blank).toBe("");
  });

  it("says nothing for a prompt that describes the goal, or with no record", () => {
    expect(leakLines("Show how many messages are unread, as a red badge.", WHY)).toEqual([]);
    expect(leakLines("Use showZero.", undefined)).toEqual([]);
  });

  it("is shown under the prompt in the review", async () => {
    const { dir } = generation();
    const path = join(dir, "generation.json");
    const gen = JSON.parse(readFileSync(path, "utf8")) as Generation;
    const alpha = gen.tasks[0];
    if (alpha?.taskDir === undefined) throw new Error("fixture");
    alpha.whyDocsNeeded = "It needs `temperature_2m`.";
    writeFileSync(join(alpha.taskDir, "prompt.md"), "Print temperature_2m for Berlin.\n");
    writeFileSync(path, JSON.stringify(gen));
    const io = scripted(["q"]);
    await reviewTasks({ dir, io });
    expect(io.printed[0]).toMatch(
      /Print temperature_2m for Berlin\.\n\n⚠ The prompt names what the docs should teach: temperature_2m\./,
    );
  });
});

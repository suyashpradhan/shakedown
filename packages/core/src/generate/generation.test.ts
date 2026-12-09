import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GenerationSchema,
  ReferenceSolutionSchema,
  ShakedownConfigSchema,
  type ShakedownError,
} from "@shakedownhq/schemas";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { LoadedConfig } from "../config.js";
import { Secret } from "../secrets.js";
import {
  type FakeOpenRouter,
  startFakeOpenRouter,
  titleOf,
} from "./fake-openrouter.test-helpers.js";
import { goodTask, MAP } from "./fixtures.test-helpers.js";
import { type GenerationEvent, newGenerationId, runGeneration } from "./generation.js";
import { type Proof, type ProveTasksOptions, writeTaskFolder } from "./prove.js";
import type { Plan, WireTask } from "./wire.js";

// The whole of `generate` except Docker: the real gateway against a fake
// OpenRouter, a fixed page map instead of a docs site, and a stand-in prover
// that passes a task when its solution's commands say "pass".

let fake: FakeOpenRouter;
let work: string;

beforeAll(async () => {
  fake = await startFakeOpenRouter();
});
afterAll(() => fake.close());
afterEach(() => {
  fake.requests.length = 0;
  rmSync(work, { recursive: true, force: true });
});

function project(): LoadedConfig {
  work = mkdtempSync(join(tmpdir(), "shakedown-generation-"));
  return {
    path: join(work, "shakedown.config.ts"),
    config: ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: "m/x" }] }),
    paths: { tasksDir: join(work, "tasks"), outDir: join(work, ".shakedown") },
    hash: "0".repeat(64),
  };
}

const plan = (...titles: string[]): Plan => ({
  ideas: titles.map((title) => ({ title, summary: title, pages: ["P1"] })),
});

/** The good fixture task, with its own id and title, and commands that decide its proof. */
function task(title: string, commands: string[]): WireTask {
  const t = goodTask();
  t.title = title;
  t.id = title.toLowerCase().replace(/\s+/g, "-");
  t.solution.commands = commands;
  return t;
}

const isRepair = (prompt: string) => prompt.includes("Your previous answer was:");

/** A prover that passes a task when one of its commands says "pass", and records its calls. */
function fakeProver(calls: ProveTasksOptions[], infra: string[] = []) {
  let run = 0;
  return async (options: ProveTasksOptions): Promise<Proof[]> => {
    calls.push(options);
    return options.tasks.map((t) => {
      writeTaskFolder(options.dir, t);
      const passed = t.solution.commands.some((c) => c.includes("pass"));
      const infraError = infra.includes(t.manifest.id);
      return {
        taskId: t.manifest.id,
        passed: passed && !infraError,
        infraError,
        runId: `run-${++run}`,
        problems: passed
          ? []
          : [
              "The reference solution ran in the sandbox and the task didn't pass:",
              "- Failed: prints",
            ],
        commands: [],
      };
    });
  };
}

const key = {
  secret: new Secret("WEATHER_API_KEY", "weather_test_0001"),
  hosts: ["api.open-meteo.test"],
  methods: "any" as const,
};

async function generate(loaded: LoadedConfig, prove: ReturnType<typeof fakeProver>, extra = {}) {
  const events: GenerationEvent[] = [];
  const result = await runGeneration({
    startUrl: MAP.startUrl,
    loaded,
    llm: fake.llm(),
    keys: [key],
    readDocs: async () => MAP,
    proveTasks: prove,
    onEvent: (e) => events.push(e),
    ...extra,
  });
  return { ...result, events };
}

describe("runGeneration", () => {
  it("writes tasks whose solutions pass, with the record, pages and solutions kept apart", async () => {
    const loaded = project();
    fake.answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan("Alpha", "Beta") }
        : { json: task(titleOf(r.prompt), ["node index.js # pass"]) };
    const calls: ProveTasksOptions[] = [];
    const { generation, dir } = await generate(loaded, fakeProver(calls), { count: 2 });

    expect(generation.tasks.map((t) => [t.taskId, t.status, t.taskDir])).toEqual([
      ["alpha", "accepted", join(loaded.paths.tasksDir, "alpha")],
      ["beta", "accepted", join(loaded.paths.tasksDir, "beta")],
    ]);
    expect(generation.costUsd).toBeCloseTo(0.03);
    expect(readdirSync(join(loaded.paths.tasksDir, "alpha")).sort()).toEqual([
      "prompt.md",
      "task.yaml",
    ]);

    expect(dir).toBe(join(loaded.paths.outDir, "generated", generation.generationId));
    expect(
      GenerationSchema.parse(JSON.parse(readFileSync(join(dir, "generation.json"), "utf8"))),
    ).toEqual(generation);
    expect(JSON.parse(readFileSync(join(dir, "pages.json"), "utf8"))).toEqual(MAP);
    const solution = ReferenceSolutionSchema.parse(
      JSON.parse(readFileSync(join(dir, "attempt-1", "solutions", "alpha.json"), "utf8")),
    );
    expect(solution.commands).toEqual(["node index.js # pass"]);

    // The prover saved runs in the generation folder, with only the task's own keys.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.runsOutDir).toBe(dir);
    expect(calls[0]?.secrets).toEqual([key]);
    expect(fake.requests[0]?.system).toContain("- WEATHER_API_KEY, valid for api.open-meteo.test");
  });

  it("sends a failed solution back once, and keeps the task when the repair passes", async () => {
    const loaded = project();
    fake.answer = (r) => {
      if (r.schema === "task_plan") return { json: plan("Alpha") };
      return isRepair(r.prompt)
        ? { json: task("Alpha fixed", ["node index.js # pass"]) }
        : { json: task("Alpha", ["node index.js"]) };
    };
    const calls: ProveTasksOptions[] = [];
    const { generation, events } = await generate(loaded, fakeProver(calls), { count: 1 });

    const [record] = generation.tasks;
    expect(record).toMatchObject({
      taskId: "alpha",
      title: "Alpha fixed",
      status: "accepted",
      repaired: true,
      runIds: ["run-1", "run-2"],
    });
    expect(calls.map((c) => c.dir.split("/").slice(-2).join("/"))).toEqual([
      "attempt-1/tasks",
      "attempt-2/tasks",
    ]);
    // The repaired version is the one written out.
    expect(readFileSync(join(loaded.paths.tasksDir, "alpha", "task.yaml"), "utf8")).toContain(
      "title: Alpha fixed",
    );
    expect(fake.requests.at(-1)?.prompt).toContain("- Failed: prints");
    expect(events.filter((e) => e.type === "repairing")).toEqual([
      { type: "repairing", taskId: "alpha" },
    ]);
  });

  describe("prompt leaks (ADR 0077)", () => {
    const WHY = "The hourly variable is called `temperature_2m`, which only the docs list.";
    const leaky = (title: string, commands: string[]) => {
      const t = task(title, commands);
      t.whyDocsNeeded = WHY;
      t.prompt = "Write `index.js` that prints temperature_2m for Berlin as `Berlin: 3.2 °C`.";
      return t;
    };

    it("records the leaks a kept task still has, and none for a clean one", async () => {
      const loaded = project();
      fake.answer = (r) => {
        if (r.schema === "task_plan") return { json: plan("Alpha", "Beta") };
        const title = titleOf(r.prompt);
        return title === "Alpha"
          ? { json: leaky("Alpha", ["node index.js # pass"]) }
          : { json: task(title, ["node index.js # pass"]) };
      };
      const { generation, dir } = await generate(loaded, fakeProver([]), { count: 2 });
      const byId = Object.fromEntries(generation.tasks.map((t) => [t.taskId, t]));
      expect(byId.alpha?.promptLeaks).toEqual(["temperature_2m"]);
      expect(byId.beta).not.toHaveProperty("promptLeaks");
      expect(
        GenerationSchema.parse(JSON.parse(readFileSync(join(dir, "generation.json"), "utf8"))),
      ).toEqual(generation);
    });

    it("updates the leaks when a failed solution is repaired", async () => {
      const loaded = project();
      fake.answer = (r) => {
        if (r.schema === "task_plan") return { json: plan("Alpha") };
        return r.prompt.includes("- Failed: prints")
          ? { json: task("Alpha", ["node index.js # pass"]) }
          : { json: leaky("Alpha", ["node index.js"]) };
      };
      const { generation } = await generate(loaded, fakeProver([]), { count: 1 });
      expect(generation.tasks[0]).toMatchObject({ status: "accepted", repaired: true });
      expect(generation.tasks[0]).not.toHaveProperty("promptLeaks");
    });
  });

  it("rejects a task whose repaired solution still fails, and writes nothing", async () => {
    const loaded = project();
    fake.answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan("Alpha") }
        : { json: task("Alpha", ["node index.js"]) };
    const { generation } = await generate(loaded, fakeProver([]), { count: 1 });
    expect(generation.tasks[0]).toMatchObject({
      status: "rejected",
      stage: "prove",
      repaired: true,
      runIds: ["run-1", "run-2"],
      problems: [
        "The reference solution ran in the sandbox and the task didn't pass:",
        "- Failed: prints",
      ],
    });
    expect(existsSync(loaded.paths.tasksDir)).toBe(false);
  });

  it("doesn't repair a task the sandbox couldn't judge", async () => {
    const loaded = project();
    fake.answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan("Alpha") }
        : { json: task("Alpha", ["node index.js"]) };
    const calls: ProveTasksOptions[] = [];
    const { generation } = await generate(loaded, fakeProver(calls, ["alpha"]), { count: 1 });
    expect(calls).toHaveLength(1);
    expect(generation.tasks[0]).toMatchObject({
      status: "rejected",
      stage: "prove",
      repaired: false,
    });
  });

  it("never takes the id of a task already in the tasks folder", async () => {
    const loaded = project();
    const existing = join(loaded.paths.tasksDir, "alpha");
    mkdirSync(existing, { recursive: true });
    writeFileSync(join(existing, "task.yaml"), "hand-written\n");
    fake.answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan("Alpha") }
        : { json: task("Alpha", ["node index.js # pass"]) };
    const { generation } = await generate(loaded, fakeProver([]), { count: 1 });
    expect(generation.tasks[0]?.taskId).toBe("alpha-2");
    expect(readFileSync(join(existing, "task.yaml"), "utf8")).toBe("hand-written\n");
    expect(existsSync(join(loaded.paths.tasksDir, "alpha-2", "task.yaml"))).toBe(true);
  });

  it("never writes over a task folder that appeared while it ran", async () => {
    const loaded = project();
    fake.answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan("Alpha") }
        : { json: task("Alpha", ["node index.js # pass"]) };
    const prove = fakeProver([]);
    const { generation } = await generate(
      loaded,
      async (options) => {
        // Someone else (another generate, a person) creates the folder meanwhile.
        mkdirSync(join(loaded.paths.tasksDir, "alpha"), { recursive: true });
        writeFileSync(join(loaded.paths.tasksDir, "alpha", "task.yaml"), "theirs\n");
        return prove(options);
      },
      { count: 1 },
    );
    expect(generation.tasks[0]).toMatchObject({ status: "rejected", stage: "prove" });
    expect(generation.tasks[0]?.problems[0]).toMatch(/^not written: .*alpha already exists$/);
    expect(readFileSync(join(loaded.paths.tasksDir, "alpha", "task.yaml"), "utf8")).toBe(
      "theirs\n",
    );
  });

  it("still writes the tasks that passed when the budget runs out during repairs", async () => {
    const loaded = project();
    fake.answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan("Alpha", "Beta") }
        : {
            json: task(
              titleOf(r.prompt),
              titleOf(r.prompt) === "Alpha" ? ["node index.js # pass"] : ["node index.js"],
            ),
          };
    // Plan and two tasks cost $0.03: nothing is left for the repair.
    const { generation } = await generate(loaded, fakeProver([]), {
      count: 2,
      llm: fake.llm(0.03),
    });
    expect(generation.tasks.map((t) => [t.taskId, t.status])).toEqual([
      ["alpha", "accepted"],
      ["beta", "rejected"],
    ]);
    expect(generation.tasks[1]?.problems.at(-1)).toMatch(
      /^not repaired: repairing task "Beta": .*reached the limit of \$0\.03$/,
    );
  });

  it("records ideas the generator rejected, and ones that never became a task", async () => {
    const loaded = project();
    fake.answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan("Alpha", "Broken") }
        : titleOf(r.prompt) === "Broken"
          ? { json: task("Broken", []) }
          : { json: task("Alpha", ["node index.js # pass"]) };
    const { generation } = await generate(loaded, fakeProver([]), { count: 2 });
    expect(generation.tasks.map((t) => [t.title, t.status, t.stage])).toEqual([
      ["Alpha", "accepted", "prove"],
      ["Broken", "rejected", "generate"],
    ]);
    expect(generation.tasks[1]?.problems).toContain(
      "solution: add the commands that run the program once",
    );
  });

  it("stops before writing anything when planning fails", async () => {
    const loaded = project();
    fake.answer = () => ({ status: 401 });
    const error = await generate(loaded, fakeProver([]), { count: 1 }).catch((e: unknown) => e);
    expect((error as ShakedownError).code).toBe("LLM_FAILED");
    expect(existsSync(loaded.paths.tasksDir)).toBe(false);
  });
});

describe("newGenerationId", () => {
  it("is sortable, names the site, and is safe as a folder name", () => {
    expect(newGenerationId("Open-Meteo.com", new Date("2026-12-04T15:30:12Z"))).toMatch(
      /^20261204-153012-open-meteo-com-[a-f0-9]{4}$/,
    );
  });
});

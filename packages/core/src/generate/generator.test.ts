import { ShakedownError } from "@shakedown-dev/schemas";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type FakeOpenRouter,
  type FakeRequest,
  startFakeOpenRouter,
  titleOf,
} from "./fake-openrouter.test-helpers.js";
import { goodTask, MAP } from "./fixtures.test-helpers.js";
import { type GenerateEvent, generateTasks, repairTask } from "./generator.js";
import type { Plan, WireTask } from "./wire.js";

// The generator with the real gateway and provider, against a local server
// that answers like OpenRouter (fake-openrouter.test-helpers.ts).

let fake: FakeOpenRouter;
let requests: FakeRequest[];
let answer: FakeOpenRouter["answer"];

beforeAll(async () => {
  fake = await startFakeOpenRouter();
  fake.answer = (r) => answer(r);
  requests = fake.requests;
});

afterAll(() => fake.close());

afterEach(() => {
  requests.length = 0;
});

const llm = (maxUsd = 5) => fake.llm(maxUsd);

const plan = (...ideas: Array<[title: string, pages: string[]]>): Plan => ({
  ideas: ideas.map(([title, pages]) => ({ title, summary: `Summary of ${title}`, pages })),
});

/** The good fixture task, retitled. */
function task(title: string, change: (t: WireTask) => void = () => {}): WireTask {
  const t = goodTask();
  t.title = title;
  change(t);
  return t;
}

describe("generateTasks", () => {
  it("plans, then writes each task from its own pages", async () => {
    answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan(["Current temperature", ["P1"]], ["Air quality", ["P2"]]) }
        : {
            json: task(titleOf(r.prompt), (t) => {
              if (titleOf(r.prompt) === "Air quality") {
                t.id = "air-quality";
                t.pages = ["P1", "P2"];
              }
            }),
          };
    const events: GenerateEvent[] = [];
    const result = await generateTasks({
      pageMap: MAP,
      llm: llm(),
      count: 2,
      onEvent: (e) => events.push(e),
    });

    expect(result.tasks.map((t) => t.manifest.id)).toEqual(["current-temperature", "air-quality"]);
    expect(result.rejected).toEqual([]);
    expect(result.costUsd).toBeCloseTo(0.03);
    expect(events[0]).toEqual({ type: "planned", ideas: ["Current temperature", "Air quality"] });

    const [planning, ...writing] = requests;
    expect(planning?.prompt).toContain("Propose 2 tasks");
    expect(planning?.prompt).toContain(
      "P2 Air Quality API — https://open-meteo.test/en/docs/air-quality-api",
    );
    const airQuality = writing.find((r) => titleOf(r.prompt) === "Air quality");
    expect(airQuality?.prompt).toContain('<page id="P2"');
    expect(airQuality?.prompt).not.toContain('<page id="P1"');
    expect(planning?.system).toContain("No API keys are available.");
  });

  it("keeps only as many ideas as asked for, and gives clashing ids a suffix", async () => {
    answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan(["One", ["P1"]], ["Two", ["P1"]], ["Three", ["P1"]]) }
        : { json: task(titleOf(r.prompt)) };
    const result = await generateTasks({ pageMap: MAP, llm: llm(), count: 2 });
    expect(result.tasks.map((t) => [t.manifest.title, t.manifest.id])).toEqual([
      ["One", "current-temperature"],
      ["Two", "current-temperature-2"],
    ]);
  });

  it("sends the problems back once, and accepts the fixed task", async () => {
    let attempt = 0;
    answer = (r) => {
      if (r.schema === "task_plan") return { json: plan(["Current temperature", ["P1"]]) };
      attempt++;
      return {
        json: task("Current temperature", (t) => {
          if (attempt === 1) t.hosts.push("evil.test");
        }),
      };
    };
    const events: GenerateEvent[] = [];
    const result = await generateTasks({
      pageMap: MAP,
      llm: llm(),
      count: 1,
      onEvent: (e) => events.push(e),
    });
    expect(result.tasks).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "accepted", title: "Current temperature", attempts: 2 });
    const repair = requests.at(-1)?.prompt ?? "";
    expect(repair).toContain(
      "It has these problems:\n- hosts: evil.test isn't mentioned in the pages the task cites",
    );
    expect(repair).toContain('"evil.test"');
  });

  it("rejects a task that is still wrong after the second try", async () => {
    answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan(["Bad", ["P1"]]) }
        : {
            json: task(
              "Bad",
              (t) => (t.checks = t.checks.filter((c) => c.type !== "httpRequestMade")),
            ),
          };
    const result = await generateTasks({ pageMap: MAP, llm: llm(), count: 1 });
    expect(result.tasks).toEqual([]);
    expect(result.rejected).toEqual([
      { title: "Bad", problems: ["checks: add an httpRequestMade check on the API host"] },
    ]);
    expect(requests.filter((r) => r.schema === "task")).toHaveLength(2);
  });

  it("rejects an idea whose pages don't exist, without writing it", async () => {
    answer = (r) =>
      r.schema === "task_plan" ? { json: plan(["Ghost", ["P7", "intro"]]) } : { json: task("x") };
    const result = await generateTasks({ pageMap: MAP, llm: llm(), count: 1 });
    expect(result.rejected).toEqual([
      { title: "Ghost", problems: ["the plan named no pages from the docs for this task"] },
    ]);
    expect(requests).toHaveLength(1);
  });

  it("loses only the task whose model call fails", async () => {
    answer = (r) => {
      if (r.schema === "task_plan") return { json: plan(["Fine", ["P1"]], ["Broken", ["P1"]]) };
      return titleOf(r.prompt) === "Broken" ? { status: 400 } : { json: task("Fine") };
    };
    const result = await generateTasks({ pageMap: MAP, llm: llm(), count: 2 });
    expect(result.tasks.map((t) => t.manifest.title)).toEqual(["Fine"]);
    expect(result.rejected[0]?.title).toBe("Broken");
    expect(result.rejected[0]?.problems[0]).toMatch(
      /^writing task "Broken": calling .* failed \(400\)/,
    );
  });

  it("stops everything when the spend limit is reached", async () => {
    answer = (r) =>
      r.schema === "task_plan" ? { json: plan(["A", ["P1"]], ["B", ["P1"]]) } : { json: task("A") };
    const error = await generateTasks({
      pageMap: MAP,
      llm: llm(0.01),
      count: 2,
      concurrency: 1,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ShakedownError);
    expect((error as ShakedownError).code).toBe("BUDGET_EXCEEDED");
  });

  it("fails when planning fails", async () => {
    answer = () => ({ status: 401 });
    const error = await generateTasks({ pageMap: MAP, llm: llm(), count: 1 }).catch(
      (e: unknown) => e,
    );
    expect((error as ShakedownError).code).toBe("LLM_FAILED");
  });

  it("tells the model about configured keys", async () => {
    answer = (r) => (r.schema === "task_plan" ? { json: plan() } : { json: task("x") });
    await generateTasks({
      pageMap: MAP,
      llm: llm(),
      count: 1,
      keys: [{ env: "WEATHER_API_KEY", hosts: ["api.open-meteo.test"] }],
    });
    expect(requests[0]?.system).toContain("- WEATHER_API_KEY, valid for api.open-meteo.test");
  });

  it.each([0, 21, 2.5])("rejects a count of %s", async (count) => {
    const error = await generateTasks({ pageMap: MAP, llm: llm(), count }).catch((e: unknown) => e);
    expect((error as ShakedownError).code).toBe("INVALID_ARGUMENT");
  });
});

describe("repairTask", () => {
  async function oneTask() {
    answer = (r) =>
      r.schema === "task_plan"
        ? { json: plan(["Current temperature", ["P1"]]) }
        : { json: task("Current temperature") };
    const { tasks } = await generateTasks({ pageMap: MAP, llm: llm(), count: 1 });
    const [generated] = tasks;
    if (generated === undefined) throw new Error("no task");
    requests.length = 0;
    return generated;
  }

  it("sends the same pages, the earlier answer and the failure, and keeps the id", async () => {
    const generated = await oneTask();
    answer = () => ({
      json: task("Current temperature, fixed", (t) => {
        t.id = "something-else";
        t.solution.commands = ["node index.js --fixed"];
      }),
    });
    const result = await repairTask({
      pageMap: MAP,
      llm: llm(),
      task: generated,
      problems: ["- prints-temperature: output didn't match ^Berlin"],
    });
    if (!result.ok) throw new Error(result.problems.join("; "));
    expect(result.task.manifest.id).toBe("current-temperature");
    expect(result.task.manifest.title).toBe("Current temperature, fixed");
    expect(result.task.solution.commands).toEqual(["node index.js --fixed"]);
    expect(result.task.draft.answer.solution.commands).toEqual(["node index.js --fixed"]);
    expect(result.costUsd).toBeCloseTo(0.01);
    const [request] = requests;
    expect(request?.prompt).toContain('<page id="P1"');
    expect(request?.prompt).toContain("Your previous answer was:");
    expect(request?.prompt).toContain("- prints-temperature: output didn't match ^Berlin");
  });

  it("validates the repaired task like a new one, with no further try", async () => {
    const generated = await oneTask();
    answer = () => ({ json: task("x", (t) => (t.hosts = ["evil.test"])) });
    const result = await repairTask({ pageMap: MAP, llm: llm(), task: generated, problems: ["p"] });
    expect(result.ok).toBe(false);
    expect(requests).toHaveLength(1);
    if (!result.ok)
      expect(result.problems).toContain(
        "hosts: evil.test isn't mentioned in the pages the task cites",
      );
  });

  it("turns a failed call into problems, and lets a spent budget through", async () => {
    const generated = await oneTask();
    answer = () => ({ status: 400 });
    const failed = await repairTask({ pageMap: MAP, llm: llm(), task: generated, problems: ["p"] });
    expect(failed.ok).toBe(false);
    const spent = fake.llm(0.01);
    answer = () => ({ json: task("x") });
    await repairTask({ pageMap: MAP, llm: spent, task: generated, problems: ["p"] });
    const error = await repairTask({
      pageMap: MAP,
      llm: spent,
      task: generated,
      problems: ["q"],
    }).catch((e: unknown) => e);
    expect((error as ShakedownError).code).toBe("BUDGET_EXCEEDED");
  });
});

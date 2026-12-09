import { TaskManifestSchema } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { goodTask, MAP } from "./fixtures.test-helpers.js";
import {
  keyLikeNames,
  slugify,
  toCheck,
  uniqueIds,
  type Validated,
  type ValidTask,
  validateTask,
} from "./validate.js";
import { WireCheckSchema, type WireTask } from "./wire.js";

function problemsOf(result: Validated): string[] {
  return result.ok ? [] : result.problems;
}

function withChanges(change: (task: WireTask) => void): WireTask {
  const task = goodTask();
  change(task);
  return task;
}

describe("validateTask", () => {
  it("turns a good answer into a task with the real manifest", () => {
    const result = validateTask(goodTask(), MAP, []);
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.task.manifest).toEqual({
      id: "current-temperature",
      title: "Print the current temperature in Berlin",
      version: 1,
      target: { docsUrl: "https://open-meteo.test/en/docs" },
      difficulty: "easy",
      timeoutSec: 300,
      maxSteps: 40,
      tags: ["weather", "forecast-api"],
      hosts: ["api.open-meteo.test"],
      docsPages: ["https://open-meteo.test/en/docs"],
      checks: [
        {
          id: "prints-temperature",
          description: "It prints the temperature.",
          type: "commandOutputMatches",
          command: "node index.js",
          pattern: "^Berlin: -?\\d+(\\.\\d+)? °C$",
          stream: "stdout",
          timeoutSec: 30,
        },
        {
          id: "asked-current",
          description: "It asked for current conditions.",
          type: "httpRequestMade",
          host: "api.open-meteo.test",
          method: "GET",
          pathPattern: "^/v1/forecast\\?(?=.*current=)",
          status: 200,
        },
      ],
      rubric: [],
    });
    expect(result.task.prompt.endsWith("\n")).toBe(true);
    expect(result.task.solution.files).toHaveLength(1);
  });

  it("survives a round trip through task.yaml", () => {
    const result = validateTask(goodTask(), MAP, []);
    if (!result.ok) throw new Error("invalid");
    const reread = TaskManifestSchema.parse(parse(stringify(result.task.manifest)));
    expect(reread).toEqual(result.task.manifest);
  });

  it("refuses page ids that weren't given", () => {
    expect(
      problemsOf(
        validateTask(
          withChanges((t) => (t.pages = ["P9"])),
          MAP,
          [],
        ),
      ),
    ).toContain('pages: "P9" is not one of the page ids given');
    expect(
      problemsOf(
        validateTask(
          withChanges((t) => (t.pages = [])),
          MAP,
          [],
        ),
      ),
    ).toContain("pages: list at least one page the task depends on");
  });

  it("refuses a host the cited pages don't mention", () => {
    const task = withChanges((t) => {
      t.hosts = ["api.open-meteo.test", "evil.test"];
    });
    expect(problemsOf(validateTask(task, MAP, []))).toEqual([
      "hosts: evil.test isn't mentioned in the pages the task cites",
    ]);
  });

  it("counts a host as mentioned only in the pages the task cites", () => {
    // air-quality-api.open-meteo.test is on P2, not P1.
    const task = withChanges(
      (t) => (t.hosts = ["air-quality-api.open-meteo.test", "api.open-meteo.test"]),
    );
    expect(problemsOf(validateTask(task, MAP, []))).toEqual([
      "hosts: air-quality-api.open-meteo.test isn't mentioned in the pages the task cites",
    ]);
    task.pages = ["P1", "P2"];
    expect(validateTask(task, MAP, []).ok).toBe(true);
  });

  it("cleans hosts written as URLs, and adds npm when the solution installs packages", () => {
    const task = withChanges((t) => {
      t.hosts = ["https://API.open-meteo.test/v1"];
      t.solution.commands = ["npm install open-meteo", "node index.js"];
    });
    const result = validateTask(task, MAP, []);
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.task.manifest.hosts).toEqual(["api.open-meteo.test", "registry.npmjs.org"]);
  });

  it("allows only configured keys", () => {
    const usesKey = withChanges((t) => {
      t.secretsUsed = ["WEATHER_API_KEY"];
      t.prompt += " Our key is in WEATHER_API_KEY.";
    });
    expect(problemsOf(validateTask(usesKey, MAP, []))).toEqual([
      "secretsUsed: WEATHER_API_KEY isn't an available key",
      "the task uses WEATHER_API_KEY, which isn't an available key",
    ]);
    const keys = [{ env: "WEATHER_API_KEY", hosts: ["api.open-meteo.test"] }];
    expect(validateTask(usesKey, MAP, keys).ok).toBe(true);
  });

  it("catches a key used in a solution or check without being declared", () => {
    const task = withChanges((t) => {
      if (t.checks[0]) t.checks[0].command = "STRIPE_SECRET_KEY=x node index.js";
    });
    expect(problemsOf(validateTask(task, MAP, []))).toEqual([
      "the task uses STRIPE_SECRET_KEY, which isn't an available key",
    ]);
  });

  it("requires a command check and an HTTP check", () => {
    const noHttp = withChanges(
      (t) => (t.checks = t.checks.filter((c) => c.type !== "httpRequestMade")),
    );
    expect(problemsOf(validateTask(noHttp, MAP, []))).toEqual([
      "checks: add an httpRequestMade check on the API host",
    ]);
    const noCommand = withChanges(
      (t) => (t.checks = t.checks.filter((c) => c.type === "httpRequestMade")),
    );
    expect(problemsOf(validateTask(noCommand, MAP, []))).toEqual([
      "checks: add a command check that runs the agent's program",
    ]);
  });

  it("refuses an HTTP check on a host the task can't reach", () => {
    const task = withChanges((t) => {
      const check = t.checks[1];
      if (check) check.host = "api.other.test";
    });
    expect(problemsOf(validateTask(task, MAP, []))).toEqual([
      "checks[1] (asked-current): host api.other.test isn't in the task's hosts",
    ]);
  });

  it("names missing fields and invalid regexes", () => {
    const task = withChanges((t) => {
      const [output, http] = t.checks;
      if (output) output.pattern = "(unclosed";
      if (http) http.host = null;
    });
    const problems = problemsOf(validateTask(task, MAP, []));
    expect(problems[0]).toMatch(/^checks\[0\] \(prints-temperature\): .*regular expression/);
    expect(problems).toContain("checks[1] (asked-current): httpRequestMade needs host");
  });

  it("refuses solution paths outside the workspace, duplicates, and an empty prompt", () => {
    const task = withChanges((t) => {
      t.prompt = "  ";
      t.solution.files = [
        { path: "../escape.js", content: "" },
        { path: "a.js", content: "" },
        { path: "a.js", content: "" },
      ];
    });
    expect(problemsOf(validateTask(task, MAP, []))).toEqual([
      "prompt: empty",
      "solution: ../escape.js must be a relative path inside the workspace",
      "solution: a.js appears twice",
    ]);
  });

  it("sets time and step limits from the difficulty", () => {
    const hard = validateTask(
      withChanges((t) => (t.difficulty = "hard")),
      MAP,
      [],
    );
    expect(hard.ok && hard.task.manifest).toMatchObject({ timeoutSec: 600, maxSteps: 80 });
  });

  it("makes an id from the title when the model's id is unusable", () => {
    const result = validateTask(
      withChanges((t) => (t.id = "!!!")),
      MAP,
      [],
    );
    expect(result.ok && result.task.manifest.id).toBe("print-the-current-temperature-in-berlin");
  });
});

// ADR 0075: tasks for a toolchain profile.
describe("validateTask for a toolchain profile", () => {
  /** A local library task: no API host, checked by running the code. */
  const libraryTask = (registry: string) =>
    withChanges((t) => {
      t.hosts = [registry];
      t.checks = t.checks.filter((c) => c.type !== "httpRequestMade");
      t.solution.commands = ["pip install somepkg", "python3 main.py"];
    });

  it("lets a python task use PyPI without the docs naming it, and records its toolchain", () => {
    const result = validateTask(libraryTask("pypi.org"), MAP, [], "python");
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.task.manifest.toolchain).toBe("python");
    expect(result.task.manifest.hosts).toEqual(["pypi.org"]);
  });

  it("needs no request check for a task with no API host, only its command check", () => {
    expect(problemsOf(validateTask(libraryTask("pypi.org"), MAP, [], "python"))).toEqual([]);
  });

  it("still needs a request check when the task calls an API", () => {
    const task = withChanges((t) => {
      t.checks = t.checks.filter((c) => c.type !== "httpRequestMade");
    });
    expect(problemsOf(validateTask(task, MAP, [], "python"))).toContain(
      "checks: add an httpRequestMade check on the API host",
    );
  });

  it("doesn't let one profile reach another's registry unless the docs name it", () => {
    expect(problemsOf(validateTask(libraryTask("pypi.org"), MAP, [], "go"))).toContain(
      "hosts: pypi.org isn't mentioned in the pages the task cites",
    );
  });

  it("records no toolchain for node, the default", () => {
    const result = validateTask(goodTask(), MAP, [], "node");
    expect(result.ok && result.task.manifest.toolchain).toBeUndefined();
  });
});

describe("toCheck", () => {
  it("leaves out optional fields the model left null", () => {
    const http = goodTask().checks[1];
    if (!http) throw new Error("fixture");
    expect(toCheck({ ...http, method: null, pathPattern: null, status: null })).toEqual({
      id: "asked-current",
      description: "It asked for current conditions.",
      type: "httpRequestMade",
      host: "api.open-meteo.test",
    });
  });

  it("can't be given noHttpErrorsFrom: the model's schema doesn't offer it", () => {
    const http = goodTask().checks[1];
    if (!http) throw new Error("fixture");
    expect(WireCheckSchema.safeParse({ ...http, type: "noHttpErrorsFrom" }).success).toBe(false);
    expect(WireCheckSchema.safeParse(http).success).toBe(true);
  });
});

describe("helpers", () => {
  it("slugify", () => {
    expect(slugify("Print the Current Temperature!")).toBe("print-the-current-temperature");
    expect(slugify("  café_crème  ")).toBe("cafe-creme");
    expect(slugify("a".repeat(70))).toHaveLength(64);
  });

  it("keyLikeNames finds credential-looking variables", () => {
    expect(
      keyLikeNames("process.env.RESEND_API_KEY and $GITHUB_TOKEN, not NODE_ENV or PM2_5"),
    ).toEqual(["RESEND_API_KEY", "GITHUB_TOKEN"]);
  });

  it("uniqueIds suffixes later clashes", () => {
    const result = validateTask(goodTask(), MAP, []);
    if (!result.ok) throw new Error("invalid");
    const task: ValidTask = result.task;
    expect(uniqueIds([task, task, task]).map((t) => t.manifest.id)).toEqual([
      "current-temperature",
      "current-temperature-2",
      "current-temperature-3",
    ]);
  });
});

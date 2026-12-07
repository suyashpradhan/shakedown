import { join } from "node:path";
import {
  type Generation,
  type LoadedConfig,
  type PageMap,
  type RunGenerationOptions,
  SCHEMA_VERSION,
  Secret,
  ShakedownConfigSchema,
  ShakedownError,
} from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import { formatGenerationSummary, generationExitCode, printGenerationEvent } from "./generate.js";

describe("the docs line", () => {
  const print = (startUrl: string, pages: number) => {
    let err = "";
    const ctx = { io: { stdout: () => {}, stderr: (t: string) => (err += t) } } as never;
    const pageMap = {
      startUrl,
      pages: Array(pages).fill({}),
      skipped: [],
      discovery: "links",
      truncated: false,
    };
    printGenerationEvent({ type: "docs", pageMap: pageMap as unknown as PageMap }, ctx, false);
    return err;
  };

  it("says when one page alone was in scope, and where to start instead", () => {
    expect(print("https://developer.entur.org/pages-journeyplanner-journeyplanner/", 1)).toBe(
      "Read 1 page from https://developer.entur.org/pages-journeyplanner-journeyplanner/ (found by links)\n" +
        "  Only pages under /pages-journeyplanner-journeyplanner/ are read. " +
        "To read more of the docs, start from https://developer.entur.org/\n",
    );
  });

  it("adds nothing from the site root, or when enough pages were read", () => {
    expect(print("https://docs.example.test/", 1)).toBe(
      "Read 1 page from https://docs.example.test/ (found by links)\n",
    );
    expect(print("https://open-meteo.test/en/docs", 35)).toBe(
      "Read 35 pages from https://open-meteo.test/en/docs (found by links)\n",
    );
  });

  it("says how many tasks it's writing, without listing them twice", () => {
    let err = "";
    const ctx = { io: { stdout: () => {}, stderr: (t: string) => (err += t) } } as never;
    printGenerationEvent(
      { type: "generate", event: { type: "planned", ideas: ["A thing", "Another"] } } as never,
      ctx,
      false,
    );
    expect(err).toBe("Writing 2 tasks\n");
  });
});

const cwd = process.cwd();

function generation(statuses: Array<"accepted" | "rejected">): Generation {
  return {
    schemaVersion: SCHEMA_VERSION,
    generationId: "20261204-120000-docs-example-test-ab12",
    startUrl: "https://docs.example.test/",
    model: "anthropic/claude-sonnet-5.5",
    requested: statuses.length,
    startedAt: "2026-12-04T12:00:00.000Z",
    endedAt: "2026-12-04T12:05:00.000Z",
    costUsd: 0.4321,
    pages: { read: 12, skipped: 1, discovery: "llms.txt", truncated: false },
    tasks: statuses.map((status, i) => ({
      title: `Task ${i}`,
      status,
      stage: i === 2 ? "generate" : "prove",
      ...(i === 2 ? {} : { taskId: `task-${i}` }),
      docsPages: [],
      repaired: false,
      runIds: [],
      problems: status === "accepted" ? [] : ["- Failed: prints"],
      ...(status === "accepted" ? { taskDir: join(cwd, "tasks", `task-${i}`) } : {}),
    })),
  };
}

describe("formatGenerationSummary", () => {
  it("lists written tasks by folder and rejected ones by why", () => {
    const text = formatGenerationSummary(
      generation(["accepted", "rejected", "rejected"]),
      join(cwd, ".shakedown/generated/x/generation.json"),
      false,
    );
    expect(text).toBe(
      [
        "",
        "1 of 3 tasks written · $0.4321",
        "  ✓ tasks/task-0",
        "  ✗ task-1 (its solution didn't pass)",
        "  ✗ Task 2 (broke a task rule)",
        "Record: .shakedown/generated/x/generation.json",
        "Read the tasks before trusting a score: shakedown review, then shakedown run",
        "",
      ].join("\n"),
    );
  });

  it("exits 1 when no task survived, 0 otherwise", () => {
    expect(generationExitCode(generation(["rejected", "rejected"]))).toBe(ExitCode.TasksFailed);
    expect(generationExitCode(generation(["rejected", "accepted"]))).toBe(ExitCode.Success);
  });
});

describe("shakedown generate", () => {
  const loaded: LoadedConfig = {
    path: join(cwd, "shakedown.config.ts"),
    config: ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: "m/one" }] }),
    paths: { tasksDir: join(cwd, "tasks"), outDir: join(cwd, ".shakedown") },
    hash: "c".repeat(64),
  };
  const modelKey = {
    secret: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
    hosts: ["openrouter.ai"],
    methods: "any" as const,
  };
  const stripeKey = {
    secret: new Secret("STRIPE_SECRET_KEY", "sk_test_not_a_real_key"),
    hosts: ["api.stripe.com"],
    methods: "any" as const,
  };

  function harness(overrides: Partial<CliDeps> = {}) {
    let out = "";
    let err = "";
    const order: string[] = [];
    const calls: { generate: RunGenerationOptions[]; config: unknown[] } = {
      generate: [],
      config: [],
    };
    const deps: CliDeps = {
      ...defaultDeps,
      loadConfigOrDefaults: async (options) => {
        calls.config.push(options);
        return { ...structuredClone(loaded), fromFile: false };
      },
      readEnvFile: () => ({}),
      resolveSecrets: () => [modelKey, stripeKey],
      dockerVersion: async () => {
        order.push("docker");
        return {
          client: { version: "29.0.0", context: "default" },
          server: { version: "29.0.0", apiVersion: "1.52", os: "linux", arch: "arm64" },
        };
      },
      installSignalCleanup: () => () => {},
      runGeneration: async (options) => {
        order.push("generate");
        calls.generate.push(options);
        options.onEvent?.({
          type: "docs",
          pageMap: {
            startUrl: options.startUrl,
            pages: [],
            skipped: [],
            discovery: "links",
            truncated: true,
          } as unknown as PageMap,
        });
        return { generation: generation(["accepted"]), dir: join(cwd, ".shakedown/generated/g") };
      },
      ...overrides,
    };
    const io = {
      stdout: (t: string) => {
        out += t;
      },
      stderr: (t: string) => {
        err += t;
      },
    };
    return { deps, io, calls, order, out: () => out, err: () => err };
  }

  it("checks Docker first, then generates with the options and only the task keys", async () => {
    const h = harness();
    const code = await run(
      [
        "node",
        "shakedown",
        "generate",
        "https://docs.example.test/",
        "-n",
        "3",
        "--max-pages",
        "9",
        "--tasks-dir",
        "t",
      ],
      h.io,
      h.deps,
    );
    expect(code).toBe(ExitCode.Success);
    expect(h.order).toEqual(["docker", "generate"]);
    const [options] = h.calls.generate;
    expect(options).toMatchObject({
      startUrl: "https://docs.example.test/",
      count: 3,
      maxPages: 9,
      tasksDir: join(process.cwd(), "t"),
      concurrency: 2,
      model: "anthropic/claude-sonnet-5.5",
    });
    expect(options?.keys).toEqual([stripeKey]);
    expect(h.calls.config).toEqual([
      { defaultModel: { provider: "openrouter", id: "anthropic/claude-sonnet-5.5" } },
    ]);
    expect(h.err()).toContain(
      "Read 0 pages from https://docs.example.test/ (found by links) · stopped at --max-pages",
    );
    expect(h.out()).toContain("1 of 1 tasks written");
  });

  it("stops before any model call when Docker isn't running", async () => {
    const h = harness({
      dockerVersion: async () => {
        throw new ShakedownError("DOCKER_UNAVAILABLE", "Docker isn't running");
      },
    });
    const code = await run(
      ["node", "shakedown", "generate", "https://docs.example.test/"],
      h.io,
      h.deps,
    );
    expect(code).toBe(ExitCode.EnvironmentError);
    expect(h.calls.generate).toEqual([]);
  });

  it("needs the OpenRouter key", async () => {
    const h = harness({ resolveSecrets: () => [stripeKey] });
    const code = await run(
      ["node", "shakedown", "generate", "https://docs.example.test/"],
      h.io,
      h.deps,
    );
    expect(code).toBe(ExitCode.EnvironmentError);
    expect(h.err()).toContain("not set: OPENROUTER_API_KEY");
  });

  it.each([
    [["ftp://docs.example.test/"], "expected an http(s) URL"],
    [["https://d.test/", "-n", "0"], "--count must be a whole number from 1 to 20"],
    [["https://d.test/", "--max-pages", "x"], "--max-pages must be a whole number"],
    [["https://d.test/", "--max-usd", "0"], "--max-usd must be a dollar amount"],
    [["https://d.test/", "-j", "9"], "--concurrency must be a whole number from 1 to 8"],
  ])("refuses %j", async (args, message) => {
    const h = harness();
    const code = await run(["node", "shakedown", "generate", ...args], h.io, h.deps);
    expect(code).toBe(ExitCode.UsageOrConfigError);
    expect(h.err()).toContain(message);
    expect(h.calls.generate).toEqual([]);
  });
});

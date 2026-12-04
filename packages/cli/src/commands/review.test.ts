import { join } from "node:path";
import { ShakedownConfigSchema } from "@shakedown-dev/core";
import { describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";

const cwd = process.cwd();
const OUT = join(cwd, ".scratch-review-out");
const DIR = join(OUT, "generated", "20261204-120000-docs-ab12");

describe("shakedown review", () => {
  function harness(overrides: Partial<CliDeps> = {}) {
    let out = "";
    const calls = {
      find: [] as Array<[string, string | undefined]>,
      review: [] as Parameters<CliDeps["reviewTasks"]>[0][],
      closed: 0,
    };
    const deps: CliDeps = {
      ...defaultDeps,
      loadConfigOrDefaults: async () => ({
        path: join(cwd, "shakedown.config.ts"),
        config: ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: "m/x" }] }),
        paths: { tasksDir: join(cwd, "tasks"), outDir: OUT },
        hash: "c".repeat(64),
        fromFile: false,
      }),
      findGeneration: (outDir, id) => {
        calls.find.push([outDir, id]);
        return DIR;
      },
      openPrompt: () => ({
        ask: async () => undefined,
        close: () => {
          calls.closed++;
        },
      }),
      reviewTasks: async (options) => {
        calls.review.push(options);
        return { kept: 2, deleted: 1, remaining: 3, missing: ["old-task"], stopped: true };
      },
      ...overrides,
    };
    const io = {
      stdout: (t: string) => {
        out += t;
      },
      stderr: () => {},
    };
    return { deps, io, calls, out: () => out };
  }

  it("reviews the newest generation, says what's left, and closes input", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "review"], h.io, h.deps)).toBe(ExitCode.Success);
    expect(h.calls.find).toEqual([[OUT, undefined]]);
    expect(h.calls.review[0]).toMatchObject({ dir: DIR, again: false });
    expect(h.out()).toContain("Reviewing .scratch-review-out/generated/20261204-120000-docs-ab12");
    expect(h.out()).toContain("Kept 2, deleted 1; 3 still to review.");
    expect(h.out()).toContain("Already gone: old-task");
    expect(h.out()).toContain(
      "Record: .scratch-review-out/generated/20261204-120000-docs-ab12/review.json",
    );
    expect(h.calls.closed).toBe(1);
  });

  it("passes the generation id and --again through", async () => {
    const h = harness();
    await run(["node", "shakedown", "review", "20261201-090000-x-0000", "--again"], h.io, h.deps);
    expect(h.calls.find).toEqual([[OUT, "20261201-090000-x-0000"]]);
    expect(h.calls.review[0]?.again).toBe(true);
  });

  it("exits 2 with a hint when there's nothing to review", async () => {
    const h = harness({ findGeneration: defaultDeps.findGeneration });
    let err = "";
    const io = { ...h.io, stderr: (t: string) => (err += t) };
    expect(await run(["node", "shakedown", "review"], io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(err).toContain("no generated tasks in");
    expect(err).toContain("shakedown generate <url>");
    expect(h.calls.review).toEqual([]);
  });
});

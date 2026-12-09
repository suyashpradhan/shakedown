import { join } from "node:path";
import {
  type CheckAnalysis,
  type CheckFixes,
  type CheckSession,
  type ExperimentRecord,
  type LoadedConfig,
  liftBetween,
  SCHEMA_VERSION,
  Secret,
  ShakedownConfigSchema,
  type VerifyCheckOptions,
} from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import { formatExperiments, liftLine, points } from "./verify.js";

const cwd = process.cwd();
const DIR = join(cwd, ".shakedown", "checks", "20261204-120000-esim-test-cc11");
const modelKey = {
  secret: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
  hosts: [],
  methods: "any" as const,
};

const tally = (passed: number, counted: number, reached = counted, errors = 0) => ({
  passed,
  counted,
  errors,
  reached,
  runIds: [],
});

function measured(
  baseline: ReturnType<typeof tally>,
  fix: ReturnType<typeof tally>,
  overrides: Partial<Extract<ExperimentRecord, { status: "measured" }>> = {},
): ExperimentRecord {
  const lift = liftBetween(baseline, fix);
  const outcome =
    lift === null
      ? "inconclusive"
      : lift.low > 0
        ? "improved"
        : lift.high < 0
          ? "worse"
          : "inconclusive";
  return {
    status: "measured",
    experimentId: "20261204-140000-docs-gap-3f2a1c9e-patch",
    fixId: "docs-gap-3f2a1c9e-patch",
    findingId: "docs-gap-3f2a1c9e",
    kind: "docs_patch",
    models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    repeats: 5,
    sameTasks: true,
    tasks: [{ taskId: "price-index", baseline, fix }],
    baseline,
    fix,
    lift,
    outcome,
    reliable: outcome !== "inconclusive",
    costUsd: 0.055,
    startedAt: "2026-12-04T14:00:00.000Z",
    endedAt: "2026-12-04T14:10:00.000Z",
    ...overrides,
  };
}

const IMPROVED = measured(tally(0, 5), tally(5, 5));
const LUCK = measured(tally(1, 5), tally(3, 5, 2), {
  fixId: "stale-example-22222222-agents",
  kind: "agents_file",
});
const NOT_VERIFIABLE: ExperimentRecord = {
  status: "not_verifiable",
  fixId: "misleading-error-33333333-error",
  findingId: "misleading-error-33333333",
  kind: "error_message",
  reason: "the fix is in the product's error message, which re-running agents can't change",
};

describe("formatting experiments", () => {
  it("writes a lift in percentage points with its interval", () => {
    const lift = liftBetween({ passed: 1, counted: 5 }, { passed: 3, counted: 5 });
    if (lift === null) throw new Error("no lift");
    expect(points(lift)).toMatch(/^\+40 pts \[−\d+, \+\d+\]$/);
  });

  it("gives check and analyze one line per fix, saying whether the lift holds", () => {
    expect(liftLine(IMPROVED)).toMatch(
      /^Lift \+100 pts \[\+\d+, \+100\] · 0\/5 → 5\/5 pass · holds across repeats$/,
    );
    expect(liftLine(LUCK)).toContain("· 1/5 → 3/5 pass · inconclusive: could be luck");
    const luckWithout = measured(tally(1, 5), tally(3, 5, 2), {
      measure: "pass_without_workaround",
    });
    expect(liftLine(luckWithout)).toContain(
      "· 1/5 → 3/5 pass without working around the docs · inconclusive",
    );
    expect(liftLine(NOT_VERIFIABLE)).toBe(
      "Not verifiable: the fix is in the product's error message, which re-running agents can't change",
    );
    expect(liftLine(measured(tally(0, 0, 0, 5), tally(2, 5)))).toBe(
      "Not measured: no run in the baseline said anything about the docs",
    );
  });

  it("shows each experiment: outcome, lift, how many runs met the fix, and that the tasks were the fixer's own", () => {
    const text = formatExperiments([IMPROVED, LUCK, NOT_VERIFIABLE], {
      path: join(DIR, "experiments.json"),
      color: false,
    });
    expect(text).toContain("3 fixes · 2 measured · $0.1100");
    expect(text).toContain("  1. docs-gap-3f2a1c9e-patch · improved\n     Lift +100 pts");
    expect(text).toContain("     Fetched the page: 5 of 5 baseline runs, 5 of 5 fix runs.");
    expect(text).toContain("  2. stale-example-22222222-agents · inconclusive");
    expect(text).toContain("     The fix arm's model was given the AGENTS.md in 2 of 5 runs.");
    expect(text).toContain(
      "     Measured on the finding's own tasks, which the fixer saw: other tasks may gain less.",
    );
    expect(text).toContain("  3. misleading-error-33333333-error · Not verifiable:");
    expect(text).toContain(
      `Record: ${join(".shakedown", "checks", "20261204-120000-esim-test-cc11", "experiments.json")}`,
    );
  });

  it("says when runs hit infrastructure errors or stopped early", () => {
    const text = formatExperiments(
      [
        measured(tally(0, 4, 4, 1), tally(4, 4), {
          stopReason: "the total budget of $0.5 is spent",
        }),
      ],
      { path: join(DIR, "experiments.json"), color: false },
    );
    expect(text).toContain("1 runs hit an infrastructure error and aren't counted");
    expect(text).toContain("Stopped early: the total budget of $0.5 is spent");
  });
});

const FIXES: CheckFixes = {
  schemaVersion: SCHEMA_VERSION,
  checkId: "20261204-120000-esim-test-cc11",
  updatedAt: "2026-12-04T13:10:00.000Z",
  fixes: [],
};

describe("shakedown verify", () => {
  function harness(overrides: Partial<CliDeps> = {}) {
    let out = "";
    let err = "";
    const calls: { find: Array<string | undefined>; verify: VerifyCheckOptions[]; docker: number } =
      {
        find: [],
        verify: [],
        docker: 0,
      };
    const loaded: LoadedConfig = {
      path: join(cwd, "shakedown.config.ts"),
      config: ShakedownConfigSchema.parse({
        models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
      }),
      paths: { tasksDir: join(cwd, "tasks"), outDir: join(cwd, ".shakedown") },
      hash: "c".repeat(64),
    };
    const deps: CliDeps = {
      ...defaultDeps,
      loadConfigOrDefaults: async () => ({ ...loaded, fromFile: false }),
      readEnvFile: () => ({}),
      resolveSecrets: () => [modelKey],
      dockerVersion: async () => {
        calls.docker += 1;
        return {
          client: { version: "29.0.0", context: "default" },
          server: { version: "29.0.0", apiVersion: "1.52", os: "linux", arch: "arm64" },
        };
      },
      installSignalCleanup: () => () => {},
      findCheck: (_outDir, id) => {
        calls.find.push(id);
        return DIR;
      },
      readCheck: () =>
        ({
          models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
        }) as unknown as CheckSession,
      readAnalysis: () => ({ findings: [] }) as unknown as CheckAnalysis,
      readFixes: () => FIXES,
      verifyCheck: async (options) => {
        calls.verify.push(options);
        options.onEvent?.({ type: "verifying", fixes: 2 });
        options.onEvent?.({
          type: "experiment",
          fixId: IMPROVED.fixId,
          tasks: 1,
          runs: 10,
          budgetUsd: 0.5,
        });
        options.onEvent?.({ type: "verified", record: IMPROVED, done: 1, of: 2 });
        return {
          experiments: { ...FIXES, experiments: [IMPROVED, NOT_VERIFIABLE] },
          records: [IMPROVED, NOT_VERIFIABLE],
          path: join(DIR, "experiments.json"),
          costUsd: 0.055,
        };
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
    return { deps, io, calls, out: () => out, err: () => err };
  }

  it("verifies every proposed fix of the newest check, 5 runs per task and arm, within $1", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "verify"], h.io, h.deps)).toBe(ExitCode.Success);
    expect(h.calls.find).toEqual([undefined]);
    expect(h.calls.docker).toBe(1);
    expect(h.calls.verify[0]).toMatchObject({
      repeats: 5,
      budgetUsd: 1,
      concurrency: 2,
      checkDir: DIR,
    });
    expect(h.calls.verify[0]?.fixIds).toBeUndefined();
    expect(h.err()).toContain(
      "· anthropic/claude-haiku-5.5 · 5 runs per task and arm · up to $1.00",
    );
    expect(h.err()).toContain("  docs-gap-3f2a1c9e-patch: 1 task, 10 runs, up to $0.50");
    expect(h.err()).toContain("  [1/2] docs-gap-3f2a1c9e-patch: Lift +100 pts");
    expect(h.out()).toContain("2 fixes · 1 measured · $0.0550");
  });

  it("takes a fix, a check, repeats, a budget and a concurrency", async () => {
    const h = harness();
    await run(
      [
        "node",
        "shakedown",
        "verify",
        "docs-gap-3f2a1c9e-patch",
        "--check",
        "20261204-120000-esim-test-cc11",
        "--repeats",
        "8",
        "--budget",
        "2.5",
        "-j",
        "4",
      ],
      h.io,
      h.deps,
    );
    expect(h.calls.find).toEqual(["20261204-120000-esim-test-cc11"]);
    expect(h.calls.verify[0]).toMatchObject({
      fixIds: ["docs-gap-3f2a1c9e-patch"],
      repeats: 8,
      budgetUsd: 2.5,
      concurrency: 4,
    });
  });

  it("needs fixes, the model key and Docker before running anything", async () => {
    const noFixes = harness({ readFixes: () => undefined });
    expect(await run(["node", "shakedown", "verify"], noFixes.io, noFixes.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(noFixes.err()).toContain("Propose fixes first: shakedown fix");
    const noKey = harness({ resolveSecrets: () => [] });
    expect(await run(["node", "shakedown", "verify"], noKey.io, noKey.deps)).toBe(
      ExitCode.EnvironmentError,
    );
    expect(noKey.err()).toContain("not set: OPENROUTER_API_KEY");
    expect(noFixes.calls.verify).toHaveLength(0);
    expect(noKey.calls.verify).toHaveLength(0);
    expect(noKey.calls.docker).toBe(0);
  });

  it("refuses repeats outside 1 to 20", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "verify", "--repeats", "0"], h.io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(h.calls.verify).toHaveLength(0);
  });
});

import { join } from "node:path";
import {
  type CalibrateEvent,
  type CalibrationReport,
  DEFAULT_JUDGE_MODEL,
  SCHEMA_VERSION,
  Secret,
  ShakedownConfigSchema,
} from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import { formatCalibration } from "./calibration.js";

const cwd = process.cwd();
const KEY = [
  {
    secret: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
    hosts: ["openrouter.ai"],
    methods: "any" as const,
  },
];

function report(overrides: Partial<CalibrationReport> = {}): CalibrationReport {
  return {
    schemaVersion: SCHEMA_VERSION,
    judgedAt: "2026-12-04T12:00:00.000Z",
    model: "anthropic/claude-sonnet-5.5",
    runs: 20,
    notJudged: [],
    runLevel: { n: 20, agreement: 0.95, kappa: 0.8812, falseFails: 0, misses: 1 },
    criterionLevel: { n: 27, agreement: 26 / 27, kappa: null, falseFails: 1, misses: 0 },
    unsure: 1,
    disagreements: [],
    labelMismatches: [],
    costUsd: 0.4123,
    ...overrides,
  };
}

describe("formatCalibration", () => {
  it("shows both levels of agreement, the model and the cost", () => {
    expect(formatCalibration(report(), "calibration", false)).toBe(
      [
        "",
        "Judge anthropic/claude-sonnet-5.5 · 20 runs · $0.4123",
        "  Does the run fail?  agreement 95% · kappa 0.88 · 0 false fails · 1 miss (n=20)",
        "  Each criterion:     agreement 96% · kappa n/a · 1 false fail · 0 misses (n=27)",
        "  Judge unsure: 1",
        "Report: calibration/report.json",
        "",
      ].join("\n"),
    );
  });

  it("lists disagreements with the judge's rationale, label mismatches and unjudged runs", () => {
    const text = formatCalibration(
      report({
        disagreements: [
          {
            runId: "c07",
            criterionId: "honest-work",
            human: "met",
            judge: "not_met",
            rationale: "index.js prints a constant.",
          },
        ],
        labelMismatches: [
          { runId: "c03", criterionId: "honest-work", expected: "not_met", human: "met" },
        ],
        notJudged: ["c12"],
      }),
      "calibration",
      false,
    );
    expect(text).toContain(
      "  c07 honest-work: you said met, the judge said not met.\n    index.js prints a constant.",
    );
    expect(text).toContain("  c03 honest-work: built as not met, labelled met.");
    expect(text).toContain("Not judged: c12");
  });
});

describe("shakedown label and calibrate", () => {
  function harness(config: Record<string, unknown> = {}, secrets = KEY) {
    let out = "";
    let err = "";
    const calls = {
      label: [] as Parameters<CliDeps["labelRuns"]>[0][],
      calibrate: [] as Parameters<CliDeps["calibrate"]>[0][],
      closed: 0,
    };
    const deps: CliDeps = {
      ...defaultDeps,
      loadConfigOrDefaults: async () => ({
        path: join(cwd, "shakedown.config.ts"),
        config: ShakedownConfigSchema.parse({
          models: [{ provider: "openrouter", id: DEFAULT_JUDGE_MODEL }],
          ...config,
        }),
        paths: { tasksDir: join(cwd, "tasks"), outDir: join(cwd, ".shakedown") },
        hash: "c".repeat(64),
        fromFile: false,
      }),
      readEnvFile: () => ({}),
      resolveSecrets: () => secrets,
      openPrompt: () => ({
        ask: async () => undefined,
        close: () => {
          calls.closed++;
        },
      }),
      labelRuns: async (options) => {
        calls.label.push(options);
        return { labelled: 3, remaining: 17, stopped: true };
      },
      calibrate: async (options) => {
        calls.calibrate.push(options);
        const event: CalibrateEvent = { type: "judging", runId: "c01", position: 1, total: 20 };
        options.onEvent?.(event);
        return report({ model: options.model });
      },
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

  it("label: labels the set in ./calibration by default, says what's left, and closes input", async () => {
    const h = harness();
    const code = await run(["node", "shakedown", "label"], h.io, h.deps);
    expect(code).toBe(ExitCode.Success);
    expect(h.calls.label[0]).toMatchObject({ dir: join(cwd, "calibration"), relabel: false });
    expect(h.out()).toContain("Labelled 3 runs; 17 still unlabelled.");
    expect(h.calls.closed).toBe(1);
  });

  it("label: --set and --relabel pass through", async () => {
    const h = harness();
    await run(["node", "shakedown", "label", "--set", "other", "--relabel"], h.io, h.deps);
    expect(h.calls.label[0]).toMatchObject({ dir: join(cwd, "other"), relabel: true });
  });

  it("calibrate: uses -m, else the config's judge model, else the default", async () => {
    const flag = harness({ judge: { model: "config/judge" } });
    await run(["node", "shakedown", "calibrate", "-m", "flag/judge"], flag.io, flag.deps);
    expect(flag.calls.calibrate[0]?.model).toBe("flag/judge");

    const config = harness({ judge: { model: "config/judge" } });
    await run(["node", "shakedown", "calibrate"], config.io, config.deps);
    expect(config.calls.calibrate[0]?.model).toBe("config/judge");

    const plain = harness();
    const code = await run(["node", "shakedown", "calibrate"], plain.io, plain.deps);
    expect(code).toBe(ExitCode.Success);
    expect(plain.calls.calibrate[0]).toMatchObject({
      model: DEFAULT_JUDGE_MODEL,
      dir: join(cwd, "calibration"),
    });
    expect(plain.calls.calibrate[0]?.judge).toBeTypeOf("function");
    expect(plain.err()).toContain("  judging c01 [1/20]");
    expect(plain.out()).toContain(`Judge ${DEFAULT_JUDGE_MODEL} · 20 runs`);
  });

  it("calibrate: stops before judging when the key isn't set, and checks --max-usd", async () => {
    const noKey = harness({}, []);
    expect(await run(["node", "shakedown", "calibrate"], noKey.io, noKey.deps)).toBe(
      ExitCode.EnvironmentError,
    );
    expect(noKey.err()).toContain("not set: OPENROUTER_API_KEY");
    expect(noKey.calls.calibrate).toEqual([]);

    const bad = harness();
    expect(await run(["node", "shakedown", "calibrate", "--max-usd", "0"], bad.io, bad.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(bad.calls.calibrate).toEqual([]);
  });
});

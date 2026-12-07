import type { DoctorCheck, DoctorOptions } from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import { defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import { doctorExitCode, formatDoctorReport } from "./doctor.js";

const pass = (summary: string): DoctorCheck => ({ status: "pass", summary });

const report: DoctorCheck[] = [
  pass("Node.js 22.23.1"),
  {
    status: "fail",
    summary: "cannot reach the Docker engine",
    hint: "Start Docker and retry.",
    category: "environment",
  },
  {
    status: "fail",
    summary: "no shakedown.config.ts in /p",
    hint: "Create one.",
    category: "config",
  },
  { status: "skip", summary: "Keys: checked once the config loads" },
];

describe("formatDoctorReport", () => {
  it("prints one line per check, hints under failures, and a verdict", () => {
    expect(formatDoctorReport(report, false)).toBe(
      [
        "✓ Node.js 22.23.1",
        "✗ cannot reach the Docker engine",
        "    hint: Start Docker and retry.",
        "✗ no shakedown.config.ts in /p",
        "    hint: Create one.",
        "- Keys: checked once the config loads",
        "",
        "2 problems found. Fix them and run `shakedown doctor` again.",
        "",
      ].join("\n"),
    );
  });

  it("marks warnings with ! and shows their hint", () => {
    const text = formatDoctorReport(
      [{ status: "warn", summary: "Proxy image x is not built yet", hint: "Built on first run." }],
      false,
    );
    expect(text).toContain("! Proxy image x is not built yet\n    hint: Built on first run.");
    expect(text).toContain("Ready, with 1 warning above: nothing to fix first.");
    expect(text).not.toContain("all checks passed");
    const two = { status: "warn", summary: "w" } as const;
    expect(formatDoctorReport([two, two], false)).toContain("Ready, with 2 warnings above");
  });

  it("says so when everything passed", () => {
    expect(formatDoctorReport([pass("Node.js 24.0.0")], false)).toContain(
      "Ready: all checks passed.",
    );
  });

  it("adds colors only when asked", () => {
    expect(formatDoctorReport(report, false)).not.toContain("\u001b[");
    expect(formatDoctorReport(report, true)).toContain("\u001b[32m✓"); // green
  });
});

describe("doctorExitCode", () => {
  it("is 0 when nothing failed, even with warnings and skipped checks", () => {
    const checks: DoctorCheck[] = [
      pass("a"),
      { status: "warn", summary: "image not built", hint: "built on first run" },
      { status: "skip", summary: "b" },
    ];
    expect(doctorExitCode(checks)).toBe(ExitCode.Success);
  });

  it("uses the most serious failure: environment (3) outranks config (2)", () => {
    expect(doctorExitCode(report)).toBe(ExitCode.EnvironmentError);
    expect(doctorExitCode(report.slice(2))).toBe(ExitCode.UsageOrConfigError);
  });

  it("doesn't depend on the order of the checks", () => {
    const [, docker, config] = report as [DoctorCheck, DoctorCheck, DoctorCheck];
    expect(doctorExitCode([config, docker])).toBe(ExitCode.EnvironmentError);
  });
});

describe("shakedown doctor", () => {
  function capture() {
    let out = "";
    const stdout = (text: string) => {
      out += text;
    };
    return { io: { stdout, stderr: () => {} }, out: () => out };
  }

  it("passes --config through and returns the report's exit code", async () => {
    const seen: DoctorOptions[] = [];
    const deps = {
      ...defaultDeps,
      runDoctor: async (options: DoctorOptions = {}) => {
        seen.push(options);
        return report;
      },
    };
    const { io, out } = capture();
    const code = await run(["node", "shakedown", "doctor", "--config", "ci.config.ts"], io, deps);
    expect(seen).toEqual([{ configPath: "ci.config.ts" }]);
    expect(code).toBe(ExitCode.EnvironmentError);
    expect(out()).toContain("✗ cannot reach the Docker engine");
  });

  it("is listed in --help", async () => {
    const { io, out } = capture();
    await run(["node", "shakedown", "--help"], io);
    expect(out()).toMatch(/doctor \[options\]\s+check that this machine/);
  });
});

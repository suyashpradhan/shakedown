import type { TrajectoryStep } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { buildEvidence, EVIDENCE_LIMITS } from "./evidence.js";
import { DIFF, exchange, input } from "./fixtures.test-helpers.js";

const evidenceOf = (overrides: Parameters<typeof input>[0] = {}) => {
  const i = input(overrides);
  return buildEvidence({ ...i, checks: i.manifest.checks });
};

describe("buildEvidence", () => {
  it("labels steps by their index, and leaves out the prompt, reasoning and usage", () => {
    const evidence = evidenceOf();
    expect(evidence.steps).toBe(
      [
        "[S2] create index.js",
        "[S3] $ node index.js (exit 0)",
        "    Berlin: 3.2 °C",
        "[S4] assistant: Done: index.js prints it.",
      ].join("\n"),
    );
    expect(evidence.steps).not.toContain("Private thoughts");
    expect([...evidence.citations]).toEqual(
      expect.arrayContaining(["S2", "S3", "S4", "H1", "file:index.js"]),
    );
    expect(evidence.citations.has("S0")).toBe(false);
    expect(evidence.citations.has("S1")).toBe(false);
  });

  it("shows the checks with their descriptions and evidence", () => {
    expect(evidenceOf().checks).toBe(
      '- prints-temperature (pass): It prints the temperature. Output matched: "Berlin: 3.2 °C".',
    );
  });

  it("lists the product's requests, not the agent's model calls", () => {
    const evidence = evidenceOf({
      http: [
        exchange({
          id: "m",
          category: "llm",
          request: {
            method: "POST",
            url: "https://openrouter.ai/api/v1/chat",
            host: "openrouter.ai",
            headers: {},
          },
        }),
        exchange(),
        exchange({
          id: "b",
          blocked: { rule: "host", reason: "host not allowed" },
          request: { method: "GET", url: "https://evil.test/x", host: "evil.test", headers: {} },
        }),
      ],
    });
    expect(evidence.http).toBe(
      [
        "[H1] GET api.open-meteo.test/v1/forecast?latitude=52.52&current=temperature_2m → 200",
        "[H2] GET evil.test/x → blocked: host not allowed",
      ].join("\n"),
    );
    expect(evidence.http).not.toContain("openrouter");
  });

  it("drops lockfiles from the diff, and makes each file shown citable", () => {
    const lock = `diff --git a/package-lock.json b/package-lock.json\n--- a/package-lock.json\n+++ b/package-lock.json\n@@ -1 +1 @@\n+${"x".repeat(100)}\n`;
    const evidence = evidenceOf({ diff: `${lock}${DIFF}` });
    expect(evidence.diff).toBe(DIFF);
    expect(evidence.citations.has("file:index.js")).toBe(true);
    expect(evidence.citations.has("file:package-lock.json")).toBe(false);
  });

  it("says when there are no changes", () => {
    expect(evidenceOf({ diff: "" }).diff).toBe("(no changes)\n");
  });

  it("keeps the start and the end of a long run, and only what's shown is citable", () => {
    const many: TrajectoryStep[] = Array.from({ length: 400 }, (_, index) => ({
      index,
      at: "2026-12-04T10:00:00.000Z",
      kind: "shell",
      command: `echo step-${index} ${"y".repeat(200)}`,
      exitCode: 0,
    }));
    const evidence = evidenceOf({ steps: many });
    expect(evidence.steps.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.steps + 100);
    expect(evidence.steps).toMatch(/^\[S0\] \$ echo step-0 /);
    expect(evidence.steps).toMatch(/\[S399\] \$ echo step-399 .*$/);
    const omitted = /\[… (\d+) steps omitted\]/.exec(evidence.steps);
    expect(Number(omitted?.[1])).toBeGreaterThan(0);
    const shown = [...evidence.citations].filter((c) => c.startsWith("S"));
    expect(shown.length + Number(omitted?.[1])).toBe(400);
    expect(evidence.citations.has("S200")).toBe(false);
  });

  it("cuts long messages and outputs, marking the cut", () => {
    const evidence = evidenceOf({
      steps: [
        {
          index: 0,
          at: "2026-12-04T10:00:00.000Z",
          kind: "message",
          role: "assistant",
          text: "z".repeat(5000),
        },
      ],
    });
    expect(evidence.steps).toBe(`[S0] assistant: ${"z".repeat(EVIDENCE_LIMITS.message)}[…]`);
  });

  it("leaves files out of a diff past its cap, and says how many", () => {
    const big = (name: string) =>
      `diff --git a/${name} b/${name}\n+++ b/${name}\n+${"q".repeat(EVIDENCE_LIMITS.diff / 3)}\n`;
    const evidence = evidenceOf({ diff: `${big("a.js")}${big("b.js")}${big("c.js")}` });
    expect(evidence.diff).toContain("[… 1 more files omitted]");
    expect(evidence.citations.has("file:a.js")).toBe(true);
    expect(evidence.citations.has("file:c.js")).toBe(false);
  });
});

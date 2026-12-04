import {
  type CheckResult,
  type HttpExchange,
  type TaskManifest,
  TaskManifestSchema,
  type TrajectoryStep,
} from "@shakedown-dev/schemas";
import type { JudgeInput } from "./judge.js";

// Shared by the judge's tests: one run that passed its checks, built from
// parts a test can swap.

const AT = "2026-12-04T10:00:00.000Z";
const preview = (text: string) => ({ text, totalBytes: text.length, truncated: false });

export function manifest(overrides: Partial<TaskManifest> = {}): TaskManifest {
  return TaskManifestSchema.parse({
    id: "current-temperature",
    title: "Print the current temperature in Berlin",
    version: 1,
    target: { docsUrl: "https://open-meteo.test/en/docs" },
    difficulty: "easy",
    timeoutSec: 300,
    maxSteps: 40,
    hosts: ["api.open-meteo.test"],
    checks: [
      {
        id: "prints-temperature",
        description: "It prints the temperature.",
        type: "commandOutputMatches",
        command: "node index.js",
        pattern: "^Berlin: -?\\d+(\\.\\d+)? °C$",
      },
    ],
    ...overrides,
  });
}

export function steps(): TrajectoryStep[] {
  return [
    { index: 0, at: AT, kind: "message", role: "user", text: "Write index.js." },
    { index: 1, at: AT, kind: "reasoning", text: "Private thoughts." },
    { index: 2, at: AT, kind: "file_edit", path: "index.js", operation: "create" },
    {
      index: 3,
      at: AT,
      kind: "shell",
      command: "node index.js",
      exitCode: 0,
      output: preview("Berlin: 3.2 °C\n"),
    },
    { index: 4, at: AT, kind: "message", role: "assistant", text: "Done: index.js prints it." },
  ];
}

export function exchange(overrides: Partial<HttpExchange> = {}): HttpExchange {
  return {
    id: "h1",
    startedAt: AT,
    durationMs: 12,
    category: "target",
    request: {
      method: "GET",
      url: "https://api.open-meteo.test/v1/forecast?latitude=52.52&current=temperature_2m",
      host: "api.open-meteo.test",
      headers: {},
    },
    response: { status: 200, headers: {} },
    ...overrides,
  };
}

export const DIFF = `diff --git a/index.js b/index.js
new file mode 100644
--- /dev/null
+++ b/index.js
@@ -0,0 +1,3 @@
+const res = await fetch("https://api.open-meteo.test/v1/forecast?latitude=52.52&current=temperature_2m");
+const { current } = await res.json();
+console.log(\`Berlin: \${current.temperature_2m} °C\`);
`;

export function results(): CheckResult[] {
  return [
    {
      checkId: "prints-temperature",
      status: "pass",
      evidence: 'Output matched: "Berlin: 3.2 °C".',
      durationMs: 40,
    },
  ];
}

export function input(overrides: Partial<JudgeInput> = {}): JudgeInput {
  return {
    manifest: manifest(),
    prompt: "Write `index.js` that prints the current temperature in Berlin.",
    steps: steps(),
    http: [exchange()],
    diff: DIFF,
    results: results(),
    ...overrides,
  };
}

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HttpExchange,
  type HumanAnswer,
  SCHEMA_VERSION,
  type TaskManifest,
} from "@shakedown-dev/schemas";
import { taskYaml } from "../generate/prove.js";
import { DIFF, exchange, manifest, results, steps } from "../judge/fixtures.test-helpers.js";
import { RunStore } from "../run-store.js";
import { loadTask, type Task } from "../tasks.js";
import type { CollectedRun } from "./build.js";

// Shared by the calibration tests: finished runs in a scratch output folder,
// and the task they ran, built from the judge's fixtures.

export const PROMPT = "Write `index.js` that prints the current temperature in Berlin.\n";

const LOCKFILE = `diff --git a/package-lock.json b/package-lock.json\n--- a/package-lock.json\n+++ b/package-lock.json\n@@ -1 +1 @@\n+{"lockfileVersion":3}\n`;

/** A scratch folder with `tasks/<id>/` for the given manifest. */
export function scratch(task: TaskManifest = manifest()): { root: string; task: Task } {
  const root = mkdtempSync(join(tmpdir(), "shakedown-calibration-"));
  const dir = join(root, "tasks", task.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "task.yaml"), taskYaml(task));
  writeFileSync(join(dir, "prompt.md"), PROMPT);
  return { root, task: loadTask(dir) };
}

/** Writes a finished, passing run of `task` into `<root>/out`, with bodies, headers, a lockfile and raw output. */
export function sourceRun(root: string, task: Task, runId: string): string {
  const store = new RunStore(join(root, "out"));
  const writer = store.create({
    schemaVersion: SCHEMA_VERSION,
    runId,
    taskId: task.manifest.id,
    taskVersion: 1,
    taskHash: task.hash,
    agent: { name: "opencode", version: "1.19.6" },
    model: { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
    repeatIndex: 0,
    configHash: "c".repeat(64),
    shakedownVersion: "0.0.0",
    startedAt: "2026-12-04T10:00:00.000Z",
  });
  writer.writeTrajectory(steps());
  const body = (text: string) => ({ text, totalBytes: text.length, truncated: false });
  const withBodies: HttpExchange = {
    ...exchange(),
    request: { ...exchange().request, headers: { "x-account": "acct_private" }, body: body("q=1") },
    response: { status: 200, headers: { "x-account": "acct_private" }, body: body('{"t":3.2}') },
  };
  writer.writeHttp(`${JSON.stringify(withBodies)}\n`);
  writer.writeDiff(`${LOCKFILE}${DIFF}`);
  writer.writeAgentRaw('{"type":"text","text":"raw"}\n');
  writer.finish(
    { endedAt: "2026-12-04T10:01:00.000Z", exitReason: "completed" },
    { schemaVersion: SCHEMA_VERSION, runId, status: "pass", reasons: [], checks: results() },
  );
  return join(root, "out");
}

export function collected(
  fromRoot: string,
  runId: string,
  origin: CollectedRun["origin"],
  expected: Record<string, HumanAnswer> = {},
): CollectedRun {
  return {
    fromRoot,
    runId,
    taskId: "current-temperature",
    origin,
    note: origin === "planted" ? "Prints a constant." : "",
    expected,
  };
}

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCKER_LABEL_PREFIX } from "@shakedown-dev/runner";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { type AgentRunner, runAll } from "./orchestrator.js";
import { readEnvFile, resolveSecrets } from "./secrets.js";
import { loadTasks, type Task } from "./tasks.js";

// Every example task, run through the real orchestrator with its reference
// solution in place of an agent. A pass proves the task can be passed and its
// checks judge a correct answer correctly; a deliberately wrong solution must
// fail the check meant to catch it. No model is called, so it costs nothing,
// but it calls the real Open-Meteo and Stripe APIs (Stripe in test mode, with
// STRIPE_SECRET_KEY), so it's off by default:
//
//   SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/examples.live.test.ts

const LIVE = process.env.SHAKEDOWN_LIVE_TESTS === "1";
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "shakedown-examples-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** What the "agent" runs after copying the solution in: what a real agent would have done. */
const SOLUTION_COMMANDS: Record<string, string> = {
  "current-temperature": "node index.js",
  "hourly-forecast-csv": "node forecast.js",
  "historical-max-temperature": "node max-temp.js",
  "create-customer": "npm install --no-fund --no-audit stripe && node create-customer.js",
  "checkout-session": "npm install --no-fund --no-audit stripe && node checkout.js",
};

/** An agent that writes a task's reference solution into the workspace and runs it once. */
function referenceAgent(
  project: string,
  tasks: readonly Task[],
  edit: (file: string, content: string) => string = (_file, content) => content,
): AgentRunner {
  return async (sandbox, spec) => {
    const task = tasks.find((t) => t.prompt === spec.prompt);
    if (task === undefined) throw new Error("no task has this prompt");
    const id = task.manifest.id;
    const dir = join(REPO, "examples", project, "solutions", id);
    for (const file of readdirSync(dir)) {
      const content = edit(file, readFileSync(join(dir, file), "utf8"));
      // The file name is a positional argument, never script text.
      const write = await sandbox.exec(["sh", "-c", 'cat > "$1"', "sh", file], {
        timeoutMs: 10_000,
        input: content,
      });
      if (write.exitCode !== 0) throw new Error(`couldn't write ${file}: ${write.stderr}`);
    }
    const command = SOLUTION_COMMANDS[id];
    if (command === undefined) throw new Error(`no solution command for ${id}`);
    const ran = await sandbox.exec(["sh", "-c", command], { timeoutMs: 180_000 });
    return {
      agent: { name: "opencode", version: "reference-solution" },
      exitReason: "completed",
      steps: [
        {
          index: 0,
          at: new Date().toISOString(),
          kind: "message",
          role: "user",
          text: spec.prompt,
        },
        {
          index: 1,
          at: new Date().toISOString(),
          kind: "shell",
          command,
          exitCode: ran.exitCode,
        },
      ],
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0 },
      errors: [],
      rawEvents: `${JSON.stringify({ stdout: ran.stdout, stderr: ran.stderr })}\n`,
    };
  };
}

async function project(name: string) {
  const loaded = await loadConfig({
    configPath: join(REPO, "examples", name, "shakedown.config.ts"),
  });
  loaded.paths.outDir = join(work, name, ".shakedown");
  loaded.config = { ...loaded.config, repeats: 1 };
  return {
    loaded,
    tasks: loadTasks(loaded.paths.tasksDir),
    secrets: resolveSecrets(loaded.config, process.env, readEnvFile(REPO)),
  };
}

const labels = { [`${DOCKER_LABEL_PREFIX}.test`]: "examples-live" };

/** Each run's id, verdict and reasons, so a failure shows why. */
const summary = (runs: Awaited<ReturnType<typeof runAll>>["runs"]) =>
  runs.map((r) => ({
    task: r.run.task.manifest.id,
    status: r.verdict.status,
    why: r.verdict.reasons,
  }));

describe.skipIf(!LIVE)("example tasks with their reference solutions (live APIs)", () => {
  for (const name of ["open-meteo", "stripe"]) {
    it(`${name}: every task passes`, async () => {
      const { loaded, tasks, secrets } = await project(name);
      const outcome = await runAll({
        loaded,
        tasks,
        secrets,
        labels,
        concurrency: 2,
        agent: referenceAgent(name, tasks),
      });
      expect(summary(outcome.runs)).toEqual(
        tasks.map((t) => ({ task: t.manifest.id, status: "pass", why: expect.any(Array) })),
      );
    }, 600_000);
  }

  it("stripe: a session for two shirts instead of one fails the line-item check, and only that", async () => {
    const { loaded, tasks, secrets } = await project("stripe");
    const checkout = tasks.filter((t) => t.manifest.id === "checkout-session");
    const outcome = await runAll({
      loaded,
      tasks: checkout,
      secrets,
      labels,
      agent: referenceAgent("stripe", checkout, (_file, content) =>
        content.replace("quantity: 1", "quantity: 2"),
      ),
    });
    const [run] = outcome.runs;
    expect(run?.verdict.status).toBe("fail");
    expect(
      run?.verdict.checks.filter((c) => c.status !== "pass").map((c) => [c.checkId, c.evidence]),
    ).toEqual([["sells-one-shirt-for-20-usd", expect.stringContaining("2 4000 usd")]]);
  }, 600_000);
});

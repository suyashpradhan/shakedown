import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCKER_LABEL_PREFIX } from "@shakedownhq/runner";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { type AgentRunner, runAll } from "./orchestrator.js";
import { resolveSecrets } from "./secrets.js";
import { loadTasks, type Task } from "./tasks.js";

// examples/in-house-api: a server on this machine with its own key, checked
// with writes allowed and with the key read-only (ADRs 0069, 0071). Each task
// runs through the real orchestrator and sandbox with its reference solution
// in place of an agent: no model, nothing leaves this machine, so it runs with
// the rest of the Docker tests.

const EXAMPLE = fileURLToPath(new URL("../../../examples/in-house-api/", import.meta.url));
const KEY = "team_test_REALVALUE0123456789";
const COMMANDS: Record<string, string> = {
  "list-design": "node list-design.js",
  "add-member": "node add-member.js",
};
// On a Linux engine the host machine is the bridge's gateway, which doesn't
// reach a server on 127.0.0.1 only (ADR 0071).
const HOST = process.platform === "linux" ? "0.0.0.0" : "127.0.0.1";

interface Server {
  port: number;
  log: Array<{ method: string; path: string; status: number; key: string | undefined }>;
  close: () => Promise<void>;
}

let server: Server;
const work = mkdtempSync(join(tmpdir(), "shakedown-in-house-"));

beforeAll(async () => {
  const { startServer } = (await import(join(EXAMPLE, "server.mjs"))) as {
    startServer: (options: {
      key: string;
      port: number;
      host: string;
      quiet: boolean;
    }) => Promise<Server>;
  };
  server = await startServer({ key: KEY, port: 0, host: HOST, quiet: true });
});

afterAll(async () => {
  await server?.close();
  rmSync(work, { recursive: true, force: true });
});

/** Writes a task's reference solution, on this test's port, and runs it once. */
function referenceAgent(tasks: readonly Task[]): AgentRunner {
  return async (sandbox, spec) => {
    const task = tasks.find((t) => t.prompt === spec.prompt);
    if (task === undefined) throw new Error("no task has this prompt");
    const id = task.manifest.id;
    const dir = join(EXAMPLE, "solutions", id);
    for (const file of readdirSync(dir)) {
      const content = readFileSync(join(dir, file), "utf8").replaceAll(
        "localhost:4010",
        `localhost:${server.port}`,
      );
      const write = await sandbox.exec(["sh", "-c", 'cat > "$1"', "sh", file], {
        timeoutMs: 10_000,
        input: content,
      });
      if (write.exitCode !== 0) throw new Error(`couldn't write ${file}: ${write.stderr}`);
    }
    const command = COMMANDS[id] ?? "false";
    const ran = await sandbox.exec(["sh", "-c", command], { timeoutMs: 60_000 });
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
        { index: 1, at: new Date().toISOString(), kind: "shell", command, exitCode: ran.exitCode },
      ],
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0 },
      errors: [],
      rawEvents: `${JSON.stringify({ stdout: ran.stdout, stderr: ran.stderr })}\n`,
    };
  };
}

async function check(configFile: string) {
  const loaded = await loadConfig({ configPath: join(EXAMPLE, configFile) });
  loaded.paths.outDir = join(work, configFile, ".shakedown");
  loaded.config = { ...loaded.config, repeats: 1, allowHosts: [`localhost:${server.port}`] };
  const tasks = loadTasks(loaded.paths.tasksDir);
  const secrets = resolveSecrets(
    loaded.config,
    // No model is called; the model's key only has to exist.
    { TEAM_API_KEY: KEY, OPENROUTER_API_KEY: "sk-or-unused" },
    {},
  );
  const outcome = await runAll({
    loaded,
    tasks,
    secrets,
    labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "examples-in-house" },
    agent: referenceAgent(tasks),
  });
  return Object.fromEntries(
    outcome.runs.map((r) => [
      r.run.task.manifest.id,
      {
        status: r.verdict.status,
        failed: r.verdict.checks.filter((c) => c.status !== "pass").map((c) => c.checkId),
      },
    ]),
  );
}

describe("examples/in-house-api, with reference solutions in a real sandbox", () => {
  it("with writes allowed, both tasks pass, and the server gets the real key", async () => {
    const before = server.log.length;
    expect(await check("shakedown.config.ts")).toEqual({
      "list-design": { status: "pass", failed: [] },
      "add-member": { status: "pass", failed: [] },
    });
    const calls = server.log.slice(before);
    expect(calls.map((c) => c.method)).toContain("POST");
    expect(calls.every((c) => c.key === KEY && c.status < 400)).toBe(true);
  }, 300_000);

  it("with the key read-only, reading passes, the write fails, and the server never sees it", async () => {
    const before = server.log.length;
    expect(await check("shakedown.readonly.config.ts")).toEqual({
      "list-design": { status: "pass", failed: [] },
      "add-member": { status: "fail", failed: ["prints-member-id", "added-member"] },
    });
    const calls = server.log.slice(before);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.map((c) => c.method)).not.toContain("POST");
  }, 300_000);
});

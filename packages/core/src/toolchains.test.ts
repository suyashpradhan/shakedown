import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCKER_LABEL_PREFIX } from "@shakedownhq/runner";
import { afterAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { loadConfig } from "./config.js";
import { type AgentRunner, runAll } from "./orchestrator.js";
import { resolveSecrets } from "./secrets.js";
import { loadTasks } from "./tasks.js";

// Toolchain profiles end to end (ADR 0075): a YAML config whose default
// profile is python, and tasks that keep it, choose go, or choose node. Each
// runs through the real orchestrator and sandbox with a reference solution in
// place of an agent: no model and no network, so it runs with the rest of the
// Docker tests.

const work = mkdtempSync(join(tmpdir(), "shakedown-toolchains-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

interface Fixture {
  toolchain?: "node" | "python" | "go";
  files: Record<string, string>;
  command: string;
  check: { command: string; pattern: string };
}

const TASKS: Record<string, Fixture> = {
  // No toolchain: the config's python.
  "python-default": {
    files: {
      "main.py":
        "import sys\nprint(f'hello from python {sys.version_info[0]}.{sys.version_info[1]}')\n",
    },
    command: "python3 main.py",
    check: { command: "python3 main.py", pattern: "^hello from python 3\\.11$" },
  },
  "go-chosen": {
    toolchain: "go",
    files: {
      "go.mod": "module example.test/hello\n\ngo 1.27\n",
      "main.go": 'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("hello from go") }\n',
    },
    command: "go run .",
    check: { command: "go run .", pattern: "^hello from go$" },
  },
  "node-chosen": {
    toolchain: "node",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: JavaScript source for the sandbox
    files: { "main.js": "console.log(`hello from node ${process.versions.node.split('.')[0]}`)\n" },
    command: "node main.js",
    // The node image has no Python: the task really ran in the node profile.
    check: {
      command: "node main.js; command -v python3 || echo 'no python'",
      pattern: "^hello from node 22\\nno python$",
    },
  },
};

function project(): string {
  const dir = join(work, "project");
  mkdirSync(join(dir, "tasks"), { recursive: true });
  writeFileSync(
    join(dir, "shakedown.config.yaml"),
    stringify({
      models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
      sandbox: { profile: "python" },
    }),
  );
  for (const [id, fixture] of Object.entries(TASKS)) {
    const folder = join(dir, "tasks", id);
    mkdirSync(folder);
    writeFileSync(join(folder, "prompt.md"), `Task ${id}.\n`);
    writeFileSync(
      join(folder, "task.yaml"),
      stringify({
        id,
        title: `Say hello (${id})`,
        version: 1,
        target: { docsUrl: "https://docs.example.test/" },
        difficulty: "easy",
        timeoutSec: 120,
        maxSteps: 10,
        ...(fixture.toolchain === undefined ? {} : { toolchain: fixture.toolchain }),
        checks: [
          {
            id: "says-hello",
            description: "It prints the greeting.",
            type: "commandOutputMatches",
            command: fixture.check.command,
            pattern: fixture.check.pattern,
            timeoutSec: 60,
          },
        ],
      }),
    );
  }
  return dir;
}

/** Writes a task's files and runs its command, as a careful agent would. */
const referenceAgent: AgentRunner = async (sandbox, spec) => {
  const id = spec.taskId;
  const fixture = TASKS[id];
  if (fixture === undefined) throw new Error(`no fixture for ${id}`);
  for (const [name, content] of Object.entries(fixture.files)) {
    const write = await sandbox.exec(["sh", "-c", 'cat > "$1"', "sh", name], {
      timeoutMs: 10_000,
      input: content,
    });
    if (write.exitCode !== 0) throw new Error(`couldn't write ${name}: ${write.stderr}`);
  }
  const ran = await sandbox.exec(["sh", "-c", fixture.command], { timeoutMs: 90_000 });
  return {
    agent: { name: "opencode", version: "reference-solution" },
    exitReason: "completed",
    steps: [
      { index: 0, at: new Date().toISOString(), kind: "message", role: "user", text: spec.prompt },
      {
        index: 1,
        at: new Date().toISOString(),
        kind: "shell",
        command: fixture.command,
        exitCode: ran.exitCode,
      },
    ],
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0 },
    errors: [],
    rawEvents: `${JSON.stringify({ stdout: ran.stdout, stderr: ran.stderr })}\n`,
  };
};

describe("toolchain profiles, through the real orchestrator and sandbox", () => {
  it("runs each task in its toolchain's image: the config's default, or the task's own", async () => {
    const loaded = await loadConfig({ cwd: project() });
    const tasks = loadTasks(loaded.paths.tasksDir);
    const outcome = await runAll({
      loaded,
      tasks,
      // No model is called; its key only has to exist.
      secrets: resolveSecrets(loaded.config, { OPENROUTER_API_KEY: "sk-or-unused" }, {}),
      labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "toolchains" },
      agent: referenceAgent,
    });
    const verdicts = Object.fromEntries(
      outcome.runs.map((r) => [
        r.run.task.manifest.id,
        `${r.verdict.status}${r.verdict.checks.map((c) => (c.status === "pass" ? "" : ` ${c.evidence || c.status}`)).join("")}`,
      ]),
    );
    expect(verdicts).toEqual({
      "python-default": "pass",
      "go-chosen": "pass",
      "node-chosen": "pass",
    });
  }, 600_000);
});

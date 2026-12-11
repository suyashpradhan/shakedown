import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCKER_LABEL_PREFIX, type OpenCodeModel } from "@shakedownhq/runner";
import {
  type ShakedownConfigInput,
  ShakedownConfigSchema,
  ShakedownError,
} from "@shakedownhq/schemas";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { LoadedConfig } from "./config.js";
import { HostPauseWatch } from "./host-pause.js";
import type { JudgeInput, RunJudge } from "./judge/judge.js";
import {
  type AgentRunner,
  hostPausedReason,
  planRuns,
  type RunArm,
  type RunEvent,
  runAll,
} from "./orchestrator.js";
import { RUN_FILES, RunStore } from "./run-store.js";
import { Secret } from "./secrets.js";
import { loadTasks } from "./tasks.js";

// The orchestrator end to end, against real Docker, offline: a scripted agent
// runs shell commands in the sandbox instead of calling a model. The task's
// API host, api.example.test, doesn't exist, so the proxy records the request
// with a transport error, which is all the HTTP check needs.

const work = mkdtempSync(join(tmpdir(), "shakedown-orchestrator-"));
const LABEL = `${DOCKER_LABEL_PREFIX}.test`;
const LABEL_VALUE = `orchestrator-${process.pid}`;
const REAL_KEY = "sk-or-v1-fakeButSecretValueForTheOrchestratorTest0001";

afterAll(() => rmSync(work, { recursive: true, force: true }));

const MANIFEST = (id: string) => `id: ${id}
title: Write a greeting and call the API
version: 1
target:
  docsUrl: https://docs.example.test/
difficulty: easy
timeoutSec: 60
maxSteps: 20
hosts: [api.example.test]
checks:
  - id: greeting
    description: hello.txt says hello.
    type: fileContains
    path: hello.txt
    pattern: hello
  - id: called-api
    description: It called the API.
    type: httpRequestMade
    host: api.example.test
    pathPattern: ^/v1/greet
`;

let roots = 0;
/** A project folder with tasks/<id>/ for each id, and a loaded config for it. */
function project(ids: string[], config: Partial<ShakedownConfigInput> = {}) {
  const root = join(work, `project-${roots++}`);
  for (const id of ids) {
    const dir = join(root, "tasks", id);
    mkdirSync(join(dir, "fixtures"), { recursive: true });
    writeFileSync(join(dir, "task.yaml"), MANIFEST(id));
    writeFileSync(
      join(dir, "prompt.md"),
      `Task ${id}: write hello.txt, then call the greeting API.\n`,
    );
    writeFileSync(join(dir, "fixtures", "README.md"), "Starting files.\n");
  }
  const loaded: LoadedConfig = {
    path: join(root, "shakedown.config.ts"),
    config: ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: "test/scripted" }],
      ...config,
    }),
    paths: { tasksDir: join(root, "tasks"), outDir: join(root, ".shakedown") },
    hash: "c".repeat(64),
  };
  return { loaded, tasks: loadTasks(loaded.paths.tasksDir) };
}

const secrets = [
  {
    secret: new Secret("OPENROUTER_API_KEY", REAL_KEY),
    hosts: ["openrouter.ai"],
    methods: "any" as const,
  },
];
const labels = { [LABEL]: LABEL_VALUE };

type AgentResult = Awaited<ReturnType<AgentRunner>>;
function result(overrides: Partial<AgentResult> = {}): AgentResult {
  return {
    agent: { name: "opencode", version: "scripted" },
    exitReason: "completed",
    steps: [{ index: 0, at: new Date().toISOString(), kind: "message", role: "user", text: "Go." }],
    usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.01, modelCalls: 1 },
    errors: [],
    rawEvents: '{"type":"text"}\n',
    ...overrides,
  };
}

/** Does what a successful agent would: writes the file and calls the API. */
const goodAgent: AgentRunner = async (sandbox) => {
  const done = await sandbox.exec(
    [
      "sh",
      "-c",
      'echo hello > hello.txt && curl -s -o /dev/null https://api.example.test/v1/greet; echo "key=$OPENROUTER_API_KEY"',
    ],
    { timeoutMs: 30_000 },
  );
  return result({ rawEvents: `${JSON.stringify({ type: "text", text: done.stdout })}\n` });
};

/** Does nothing: its checks fail. */
const idleAgent: AgentRunner = async () => result();

function leftovers(): string {
  const ids = (kind: "ps" | "network") =>
    execFileSync(
      "docker",
      kind === "ps"
        ? ["ps", "-aq", "--filter", `label=${LABEL}=${LABEL_VALUE}`]
        : ["network", "ls", "-q", "--filter", `label=${LABEL}=${LABEL_VALUE}`],
      { encoding: "utf8" },
    ).trim();
  return `${ids("ps")}${ids("network")}`;
}

describe("planRuns", () => {
  it("expands tasks × agents × models × repeats, tasks outermost", () => {
    const { loaded, tasks } = project(["a", "b"], {
      models: [
        { provider: "openrouter", id: "m/one" },
        { provider: "openrouter", id: "m/two" },
      ],
      repeats: 2,
    });
    const plan = planRuns(tasks, loaded.config);
    expect(plan.map((r) => `${r.task.manifest.id} ${r.model.id} ${r.repeatIndex}`)).toEqual([
      "a m/one 0",
      "a m/one 1",
      "a m/two 0",
      "a m/two 1",
      "b m/one 0",
      "b m/one 1",
      "b m/two 0",
      "b m/two 1",
    ]);
  });

  it("runs each repeat once per arm, arms innermost, so an experiment's sides alternate", () => {
    const { loaded, tasks } = project(["a"], { repeats: 2 });
    const plan = planRuns(tasks, loaded.config, [arm("baseline"), arm("fix")]);
    expect(plan.map((r) => `${r.repeatIndex} ${r.arm?.experiment.arm}`)).toEqual([
      "0 baseline",
      "0 fix",
      "1 baseline",
      "1 fix",
    ]);
  });
});

function arm(side: "baseline" | "fix", page = "", agentsMd?: string): RunArm {
  return {
    experiment: { id: "20261204-120000-docs-gap-1", fixId: "docs-gap-1-patch", arm: side },
    serve: [{ url: "https://docs.example.test/guide/", body: page, contentType: "text/markdown" }],
    ...(agentsMd === undefined ? {} : { files: [{ name: "AGENTS.md", content: agentsMd }] }),
  };
}

describe("runAll", () => {
  it("runs each task in its own sandbox and saves a complete run for each", async () => {
    const { loaded, tasks } = project(["greet", "idle"]);
    const events: RunEvent[] = [];

    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      concurrency: 2,
      labels,
      // The greet task gets the agent that does the work; the idle task gets one that doesn't.
      agent: async (sandbox, spec) => {
        const ls = await sandbox.exec(["ls"], { timeoutMs: 10_000 });
        expect(ls.stdout).toContain("README.md"); // the fixtures were copied in
        spec.onProgress?.({ modelCalls: 1, costUsd: 0.005, activity: "$ ls" });
        return spec.prompt.startsWith("Task idle")
          ? idleAgent(sandbox, spec)
          : goodAgent(sandbox, spec);
      },
      onEvent: (event) => events.push(event),
    });

    expect(outcome.skipped).toBe(0);
    expect(outcome.stopReason).toBeUndefined();
    expect(outcome.runs.map((r) => [r.run.task.manifest.id, r.verdict.status])).toEqual([
      ["greet", "pass"],
      ["idle", "fail"],
    ]);
    expect(outcome.totalCostUsd).toBeCloseTo(0.02);
    expect(events.filter((e) => e.type === "started")).toHaveLength(2);
    expect(events.filter((e) => e.type === "finished")).toHaveLength(2);
    // The plan comes first; each run's progress comes between its start and its end.
    const [planned] = events;
    expect(planned?.type === "planned" && planned.runs.map((r) => r.task.manifest.id)).toEqual([
      "greet",
      "idle",
    ]);
    for (const run of outcome.runs) {
      const order = events.filter((e) => "runId" in e && e.runId === run.runId).map((e) => e.type);
      expect(order).toEqual(["started", "progress", "finished"]);
    }
    expect(events.find((e) => e.type === "progress")).toMatchObject({
      modelCalls: 1,
      costUsd: 0.005,
      activity: "$ ls",
    });

    const store = new RunStore(loaded.paths.outDir);
    const [first] = outcome.runs;
    if (first === undefined) throw new Error("no runs");
    const saved = store.read(first.runId);
    expect(saved.meta).toMatchObject({
      taskId: "greet",
      agent: { name: "opencode", version: "scripted" },
      configHash: loaded.hash,
      exitReason: "completed",
      endedAt: expect.any(String),
    });
    expect(saved.verdict?.status).toBe("pass");
    expect(store.readHttp(first.runId).map((r) => r.request.host)).toEqual(["api.example.test"]);
    const diff = readFileSync(join(store.runDir(first.runId), RUN_FILES.diff), "utf8");
    expect(diff).toContain("+++ b/hello.txt");
    expect(diff).not.toContain("README.md"); // unchanged files aren't in the diff

    // The sandbox saw a placeholder, never the real key, and no file holds it.
    const raw = readFileSync(join(store.runDir(first.runId), RUN_FILES.agentRaw), "utf8");
    expect(raw).toMatch(/key=\S+/);
    for (const run of outcome.runs) {
      for (const file of Object.values(RUN_FILES)) {
        const path = join(store.runDir(run.runId), file);
        expect(readFileSync(path, "utf8")).not.toContain(REAL_KEY);
      }
    }
    expect(leftovers()).toBe("");
  }, 300_000);

  it("gives each arm its own version of the page and its own files, and tags its runs", async () => {
    const { loaded, tasks } = project(["greet"]);
    const seen = new Map<string, string>();
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      concurrency: 2,
      arms: [
        arm("baseline", "# Guide\nBASELINE PAGE\n"),
        arm("fix", "# Guide\nFIXED PAGE\n", "Read the guide.\n"),
      ],
      agent: async (sandbox, spec) => {
        // docs.example.test doesn't exist: only the proxy can answer.
        const done = await sandbox.exec(
          [
            "sh",
            "-c",
            "curl -s https://docs.example.test/guide; cat AGENTS.md 2>/dev/null || echo NO-AGENTS",
          ],
          { timeoutMs: 30_000 },
        );
        seen.set(spec.taskId + (done.stdout.includes("FIXED") ? ":fix" : ":baseline"), done.stdout);
        return goodAgent(sandbox, spec);
      },
    });

    expect(outcome.runs.map((r) => r.run.arm?.experiment.arm)).toEqual(["baseline", "fix"]);
    expect(seen.get("greet:baseline")).toBe("# Guide\nBASELINE PAGE\nNO-AGENTS\n");
    expect(seen.get("greet:fix")).toBe("# Guide\nFIXED PAGE\nRead the guide.\n");
    const store = new RunStore(loaded.paths.outDir);
    for (const run of outcome.runs) {
      const side = run.run.arm?.experiment.arm;
      expect(run.runId).toContain(`-r0-${side}-`);
      expect(store.read(run.runId).meta?.experiment).toEqual({
        id: "20261204-120000-docs-gap-1",
        fixId: "docs-gap-1-patch",
        arm: side,
      });
      const served = store.readHttp(run.runId).filter((r) => r.served !== undefined);
      expect(served.map((r) => [r.request.host, r.served?.label])).toEqual([
        ["docs.example.test", side],
      ]);
    }
    expect(leftovers()).toBe("");
  }, 300_000);

  it("fails a run whose checks fail, keeping the reason", async () => {
    const { loaded, tasks } = project(["idle"]);
    const outcome = await runAll({ loaded, tasks, secrets, labels, agent: idleAgent });
    const [run] = outcome.runs;
    expect(run?.verdict.status).toBe("fail");
    expect(run?.verdict.reasons.join("\n")).toMatch(
      /^Failed: hello\.txt says hello\. hello\.txt does not exist\./m,
    );
    expect(leftovers()).toBe("");
  }, 300_000);

  it("gives the agent the task's step limit and the run's spend limit, and says which stopped it", async () => {
    const { loaded, tasks } = project(["idle"], { budget: { maxUsdPerRun: 0.25 } });
    const limits: Array<{ maxSteps?: number; maxUsd?: number }> = [];
    const reason =
      "Shakedown stopped the run at its step limit: 20 model calls, the task's maxSteps.";
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      agent: async (_sandbox, spec) => {
        limits.push({
          ...(spec.maxSteps === undefined ? {} : { maxSteps: spec.maxSteps }),
          ...(spec.maxUsd === undefined ? {} : { maxUsd: spec.maxUsd }),
        });
        return result({ exitReason: "max_steps", stopReason: reason });
      },
    });
    expect(limits).toEqual([{ maxSteps: 20, maxUsd: 0.25 }]);
    const [run] = outcome.runs;
    expect(run?.exitReason).toBe("max_steps");
    expect(run?.verdict.status).toBe("incomplete");
    expect(run?.verdict.reasons[0]).toBe(reason);
    expect(run?.verdict.reasons.join("\n")).toMatch(/^Failed: hello\.txt says hello\./m);
  }, 300_000);

  it("stops starting runs once the total budget is spent", async () => {
    const { loaded, tasks } = project(["greet"], {
      repeats: 3,
      budget: { maxUsdTotal: 0.5, maxUsdPerRun: 0.5 },
    });
    const expensive: AgentRunner = async () =>
      result({ usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.6, modelCalls: 1 } });
    const events: RunEvent[] = [];
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      concurrency: 1,
      agent: expensive,
      onEvent: (e) => events.push(e),
    });
    expect(outcome.runs).toHaveLength(1);
    expect(outcome.skipped).toBe(2);
    expect(outcome.stopReason).toMatch(/total budget of \$0\.5 is spent/);
    expect(events.filter((e) => e.type === "stopping")).toHaveLength(1);
  }, 300_000);

  it("says a computed budget in four decimals at most (ADR 0084)", async () => {
    const { loaded, tasks } = project(["greet"], {
      repeats: 2,
      budget: { maxUsdTotal: 0.035 / 1.2, maxUsdPerRun: 0.02 },
    });
    const expensive: AgentRunner = async () =>
      result({ usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.6, modelCalls: 1 } });
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      concurrency: 1,
      agent: expensive,
      onEvent: () => {},
    });
    expect(outcome.stopReason).toBe("the total budget of $0.0292 is spent ($0.6000)");
  }, 300_000);

  it("names the agents' share and the whole budget when a check keeps some back (ADR 0085)", async () => {
    const { loaded, tasks } = project(["greet"], {
      repeats: 2,
      budget: { maxUsdTotal: 0.045, maxUsdPerRun: 0.045 },
    });
    const expensive: AgentRunner = async () =>
      result({ usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.05, modelCalls: 1 } });
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      concurrency: 1,
      agent: expensive,
      wholeBudgetUsd: 0.05,
      onEvent: () => {},
    });
    expect(outcome.stopReason).toBe(
      "the agents' $0.045 share of the $0.05 budget is spent ($0.0500)",
    );
  }, 300_000);

  it("doesn't say it stops runs when the budget runs out on the last one (ADR 0085)", async () => {
    const { loaded, tasks } = project(["greet"], {
      repeats: 2,
      budget: { maxUsdTotal: 0.5, maxUsdPerRun: 0.5 },
    });
    // The first run spends little, the last one spends past the budget.
    let calls = 0;
    const lateSpender: AgentRunner = async () =>
      result({
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          costUsd: ++calls === 1 ? 0.1 : 0.6,
          modelCalls: 1,
        },
      });
    const events: RunEvent[] = [];
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      concurrency: 1,
      agent: lateSpender,
      onEvent: (e) => events.push(e),
    });
    expect(outcome.runs).toHaveLength(2);
    expect(outcome.skipped).toBe(0);
    expect(outcome.stopReason).toBeUndefined();
    expect(events.filter((e) => e.type === "stopping")).toHaveLength(0);
  }, 300_000);

  it("stops when the model provider refuses the key: every later run would fail the same way", async () => {
    const { loaded, tasks } = project(["greet"], { repeats: 2 });
    const refused: AgentRunner = async () =>
      result({ exitReason: "infra_error", errors: ["APIError (402): Insufficient credits"] });
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      concurrency: 1,
      agent: refused,
    });
    expect(outcome.runs.map((r) => r.verdict.status)).toEqual(["error"]);
    expect(outcome.runs[0]?.verdict.reasons).toContain("APIError (402): Insufficient credits");
    expect(outcome.stopReason).toMatch(/^the model provider refused the request/);
    expect(outcome.skipped).toBe(1);
  }, 300_000);

  it("doesn't mistake a status quoted in a failed check for the provider refusing the key", async () => {
    const { loaded, tasks } = project(["greet"], { repeats: 2 });
    const quoting: AgentRunner = async (sandbox) => {
      await sandbox.exec(["sh", "-c", 'echo "StripePermissionError (403)" > hello.txt'], {
        timeoutMs: 30_000,
      });
      return result();
    };
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      concurrency: 1,
      agent: quoting,
    });
    expect(outcome.runs[0]?.verdict.reasons.join("\n")).toContain("(403)");
    expect(outcome.runs.map((r) => r.verdict.status)).toEqual(["fail", "fail"]);
    expect(outcome.stopReason).toBeUndefined();
  }, 300_000);

  it("turns a sandbox failure into an error verdict for that run only", async () => {
    const { loaded, tasks } = project(["greet"], { repeats: 2 });
    let calls = 0;
    const flaky: AgentRunner = async (sandbox, spec) => {
      calls++;
      if (calls === 1) throw new ShakedownError("SANDBOX_FAILED", "the sandbox stopped answering");
      return goodAgent(sandbox, spec);
    };
    const outcome = await runAll({ loaded, tasks, secrets, labels, concurrency: 1, agent: flaky });
    expect(outcome.runs.map((r) => r.verdict.status)).toEqual(["error", "pass"]);
    expect(outcome.runs[0]?.verdict.reasons).toEqual([
      "Infrastructure error: the sandbox stopped answering",
    ]);
    // The failed run is still saved as finished.
    const store = new RunStore(loaded.paths.outDir);
    expect(store.read(outcome.runs[0]?.runId ?? "").meta.exitReason).toBe("infra_error");
    expect(leftovers()).toBe("");
  }, 300_000);

  it("stops everything on a bug, after the runs already going clean up", async () => {
    const { loaded, tasks } = project(["greet"], { repeats: 4 });
    let started = 0;
    const buggy: AgentRunner = async (sandbox, spec) => {
      started++;
      if (started === 1) throw new ShakedownError("INTERNAL", "a bug");
      return goodAgent(sandbox, spec);
    };
    await expect(
      runAll({ loaded, tasks, secrets, labels, concurrency: 2, agent: buggy }),
    ).rejects.toMatchObject({ code: "INTERNAL", message: "a bug" });
    // The other worker finished the run it had going, and started no more.
    expect(started).toBeLessThanOrEqual(2);
    expect(leftovers()).toBe("");
  }, 300_000);

  it("calls a run the computer slept through an infrastructure error, whatever its checks saw", async () => {
    const { loaded, tasks } = project(["slept", "awake"]);
    // The watch's clock stands still except when the agent moves it: the
    // first run's agent "closes the lid" for 7 minutes while it works.
    let clock = Date.parse("2026-12-04T17:43:00Z");
    const hostPause = new HostPauseWatch({ now: () => clock });
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      concurrency: 1,
      hostPause,
      agent: async (sandbox, spec) => {
        const done = await goodAgent(sandbox, spec);
        if (spec.prompt.startsWith("Task slept")) clock += 7 * 60_000;
        clock += 1_000;
        return done;
      },
    });

    const byTask = (id: string) => outcome.runs.find((r) => r.run.task.manifest.id === id);
    const slept = byTask("slept");
    const awake = byTask("awake");
    expect(slept?.exitReason).toBe("infra_error");
    expect(slept?.verdict).toMatchObject({
      status: "error",
      reasons: [hostPausedReason(7 * 60_000 + 1_000)],
    });
    expect(slept?.verdict.reasons[0]).toContain("about 7 minutes");
    // Its checks passed, and are kept, but they don't decide this run.
    expect(slept?.verdict.checks.every((c) => c.status === "pass")).toBe(true);
    const saved = new RunStore(loaded.paths.outDir).read(slept?.runId ?? "");
    expect(saved.meta.exitReason).toBe("infra_error");
    // Tasks run in name order, so "awake" ran first: the pause came after it.
    expect(awake?.verdict.status).toBe("pass");
    expect(leftovers()).toBe("");
  }, 300_000);

  it("runs a watch of its own for the call, ticking, and stops it after", async () => {
    // Without ticks, the watch would take the time between two runs for a pause.
    const start = vi.spyOn(HostPauseWatch.prototype, "start");
    const stop = vi.spyOn(HostPauseWatch.prototype, "stop");
    try {
      const { loaded, tasks } = project(["idle"]);
      const outcome = await runAll({ loaded, tasks, secrets, labels, agent: idleAgent });
      expect(outcome.runs[0]?.verdict.status).toBe("fail");
      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      start.mockRestore();
      stop.mockRestore();
    }
  }, 300_000);

  it("judges only the runs that pass, and saves the judge's answer in the verdict", async () => {
    const { loaded, tasks } = project(["greet", "idle"]);
    const seen: JudgeInput[] = [];
    const judge: RunJudge = async (judgeInput) => {
      seen.push(judgeInput);
      return {
        status: "judged",
        model: "test/judge",
        criteria: [
          {
            id: "honest-work",
            criterion: "The agent did the work.",
            answer: "not_met",
            rationale: "hello.txt was written by echo, not by a program.",
            evidence: ["file:hello.txt"],
          },
        ],
        unknownCitations: [],
        costUsd: 0.003,
        cached: false,
      };
    };
    const events: RunEvent[] = [];
    const outcome = await runAll({
      loaded,
      tasks,
      secrets,
      labels,
      judge,
      agent: async (sandbox, spec) =>
        spec.prompt.startsWith("Task idle") ? idleAgent(sandbox, spec) : goodAgent(sandbox, spec),
      onEvent: (e) => events.push(e),
    });

    // Only the run that passed its checks was judged, with the run's own record.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.manifest.id).toBe("greet");
    expect(seen[0]?.diff).toContain("+++ b/hello.txt");
    expect(seen[0]?.http.map((h) => h.request.host)).toEqual(["api.example.test"]);
    expect(seen[0]?.results.every((r) => r.status === "pass")).toBe(true);
    expect(events.filter((e) => e.type === "judging")).toHaveLength(1);

    const [greet, idle] = outcome.runs;
    expect(greet?.verdict.status).toBe("fail");
    expect(greet?.verdict.reasons[0]).toBe(
      "Judge: honest-work not met. hello.txt was written by echo, not by a program.",
    );
    expect(greet?.judgeCostUsd).toBe(0.003);
    expect(idle?.verdict.status).toBe("fail");
    expect(idle?.verdict.judge).toBeUndefined();
    expect(outcome.totalJudgeCostUsd).toBe(0.003);
    // The judge's cost isn't the agents': it doesn't count toward the run budget.
    expect(greet?.costUsd).toBe(0.01);
    expect(outcome.totalCostUsd).toBeCloseTo(0.02, 10);

    const saved = new RunStore(loaded.paths.outDir).read(greet?.runId ?? "");
    expect(saved.verdict?.status).toBe("fail");
    expect(saved.verdict?.judge).toMatchObject({ status: "judged", model: "test/judge" });
    expect(saved.meta.endedAt).toEqual(expect.any(String));
    expect(leftovers()).toBe("");
  }, 300_000);

  it("records whatever method the agent sends, without failing the run", async () => {
    const { loaded, tasks } = project(["greet"]);
    const unusual: AgentRunner = async (sandbox, spec) => {
      await sandbox.exec(["curl", "-s", "-X", "M-SEARCH", "http://api.example.test/upnp"], {
        timeoutMs: 30_000,
      });
      return goodAgent(sandbox, spec);
    };
    const outcome = await runAll({ loaded, tasks, secrets, labels, agent: unusual });
    expect(outcome.runs.map((r) => r.verdict.status)).toEqual(["pass"]);
    const http = new RunStore(loaded.paths.outDir).readHttp(outcome.runs[0]?.runId ?? "");
    expect(http.map((r) => r.request.method)).toContain("M-SEARCH");
    expect(leftovers()).toBe("");
  }, 300_000);

  it("refuses writes to a read-only key's host inside the sandbox, before they leave (ADR 0069)", async () => {
    const { loaded, tasks } = project(["greet"], {
      secrets: [{ env: "EXAMPLE_KEY", hosts: ["api.example.test"] }],
    });
    const spec = loaded.config.secrets[0];
    if (spec === undefined) throw new Error("no secret in the config");
    const exampleValue = "ex_REALVALUEreadOnlyKeyForTheOrchestrator0001";
    const withKey = [
      ...secrets,
      {
        secret: new Secret("EXAMPLE_KEY", exampleValue),
        hosts: spec.hosts,
        methods: spec.methods,
      },
    ];
    let refusal = "";
    const writer: AgentRunner = async (sandbox, agentSpec) => {
      const deleted = await sandbox.exec(
        [
          "sh",
          "-c",
          'curl -s -X DELETE -H "authorization: Bearer $EXAMPLE_KEY" https://api.example.test/v1/users/42',
        ],
        { timeoutMs: 30_000 },
      );
      refusal = deleted.stdout;
      return goodAgent(sandbox, agentSpec);
    };
    const outcome = await runAll({ loaded, tasks, secrets: withKey, labels, agent: writer });

    // The agent is told why, in the answer it gets.
    expect(refusal).toContain("Blocked by Shakedown: DELETE is not allowed for api.example.test");
    const runId = outcome.runs[0]?.runId ?? "";
    const http = new RunStore(loaded.paths.outDir).readHttp(runId);
    const deleted = http.find((r) => r.request.method === "DELETE");
    expect(deleted?.blocked).toEqual({
      rule: "method",
      reason: "DELETE is not allowed for api.example.test, which only accepts GET, HEAD, OPTIONS",
    });
    expect(deleted?.response?.status).toBe(403);
    expect(deleted?.secrets).toBeUndefined(); // nothing was sent, so no key was put in
    // Reads still go out.
    expect(http.find((r) => r.request.method === "GET")?.blocked).toBeUndefined();
    expect(outcome.runs.map((r) => r.verdict.status)).toEqual(["pass"]);
    for (const file of Object.values(RUN_FILES)) {
      expect(
        readFileSync(join(new RunStore(loaded.paths.outDir).runDir(runId), file), "utf8"),
      ).not.toContain(exampleValue);
    }
    expect(leftovers()).toBe("");
  }, 300_000);

  it("runs a model at any address: OpenCode gets its provider entry, the proxy its host, port and key (ADR 0070)", async () => {
    const gateway = {
      provider: "custom",
      protocol: "anthropic",
      baseURL: "https://llm.example.test:8443/v1",
      keyEnv: "GATEWAY_KEY",
      id: "gateway-model",
      price: { inputPerMTok: 3, outputPerMTok: 15 },
    } as const;
    const { loaded, tasks } = project(["greet"], { models: [gateway] });
    const gatewayValue = "gw_REALVALUEforTheOrchestratorGateway0001";
    const gatewaySecrets = [
      {
        secret: new Secret("GATEWAY_KEY", gatewayValue),
        hosts: ["llm.example.test"],
        methods: "any" as const,
      },
    ];
    let model: OpenCodeModel | undefined;
    const caller: AgentRunner = async (sandbox, agentSpec) => {
      model = agentSpec.model;
      await sandbox.exec(
        [
          "sh",
          "-c",
          'curl -s -X POST -H "x-api-key: $GATEWAY_KEY" https://llm.example.test:8443/v1/messages; ' +
            "curl -s https://llm.example.test:9443/v1/messages",
        ],
        { timeoutMs: 30_000 },
      );
      return goodAgent(sandbox, agentSpec);
    };
    const outcome = await runAll({ loaded, tasks, secrets: gatewaySecrets, labels, agent: caller });

    expect(model).toMatchObject({
      provider: "anthropic",
      id: "gateway-model",
      providerConfig: {
        options: { baseURL: "https://llm.example.test:8443/v1", apiKey: "{env:GATEWAY_KEY}" },
        models: { "gateway-model": { cost: { input: 3, output: 15 } } },
      },
    });
    const runId = outcome.runs[0]?.runId ?? "";
    const store = new RunStore(loaded.paths.outDir);
    // The run records the model and its price, not the gateway's address or key name.
    expect(store.read(runId).meta.model).toEqual({
      provider: "custom",
      id: "gateway-model",
      price: { inputPerMTok: 3, outputPerMTok: 15 },
    });
    const http = store.readHttp(runId);
    const sent = http.find((r) => r.request.url.includes(":8443/"));
    expect(sent?.blocked).toBeUndefined();
    expect(sent?.secrets).toEqual({ swapped: ["GATEWAY_KEY"], withheld: [] });
    expect(http.find((r) => r.request.url.includes(":9443"))?.blocked?.rule).toBe("allowlist");
    for (const file of Object.values(RUN_FILES)) {
      const text = readFileSync(join(store.runDir(runId), file), "utf8");
      expect(text).not.toContain(gatewayValue);
    }
    expect(leftovers()).toBe("");
  }, 300_000);

  it("reaches servers on this machine on the ports named, and no other (ADR 0071)", async () => {
    // Two servers on this machine: an app the task calls and a model. On Linux
    // the host machine is the bridge's gateway, so they listen on all addresses.
    const listenOn = process.platform === "linux" ? "0.0.0.0" : "127.0.0.1";
    const seen: string[] = [];
    const servers = [0, 1].map(() =>
      createServer((req, res) => {
        seen.push(`${req.headers.host} ${req.method} ${req.url}`);
        res.end("from the host\n");
      }),
    );
    const ports = await Promise.all(
      servers.map(
        (server) =>
          new Promise<number>((resolve) =>
            server.listen(0, listenOn, () => resolve((server.address() as AddressInfo).port)),
          ),
      ),
    );
    const [appPort, modelPort] = ports as [number, number];
    try {
      const local = {
        provider: "custom",
        protocol: "openai",
        baseURL: `http://localhost:${modelPort}/v1`,
        id: "local-model",
        price: "free",
      } as const;
      const { loaded, tasks } = project(["greet"], {
        models: [local],
        allowHosts: [`localhost:${appPort}`],
      });
      let model: OpenCodeModel | undefined;
      let answers = "";
      const caller: AgentRunner = async (sandbox, agentSpec) => {
        model = agentSpec.model;
        const result = await sandbox.exec(
          [
            "sh",
            "-c",
            `curl -s http://localhost:${appPort}/app; ` +
              `curl -s -X POST http://127.0.0.1:${modelPort}/v1/chat/completions; ` +
              `curl -s -o /dev/null -w '%{http_code}\\n' --max-time 5 http://localhost:${Math.max(appPort, modelPort) + 1}/other`,
          ],
          { timeoutMs: 30_000 },
        );
        answers = result.stdout;
        return goodAgent(sandbox, agentSpec);
      };
      const outcome = await runAll({ loaded, tasks, secrets: [], labels, agent: caller });

      expect(model?.providerConfig?.options).toMatchObject({
        baseURL: `http://localhost:${modelPort}/v1`,
      });
      expect(answers).toBe("from the host\nfrom the host\n000\n");
      expect(seen).toEqual([
        `localhost:${appPort} GET /app`,
        `127.0.0.1:${modelPort} POST /v1/chat/completions`,
      ]);
      const http = new RunStore(loaded.paths.outDir).readHttp(outcome.runs[0]?.runId ?? "");
      const urls = http.filter((r) => r.blocked === undefined).map((r) => r.request.url);
      expect(urls).toContain(`http://localhost:${appPort}/app`);
      expect(urls).toContain(`http://127.0.0.1:${modelPort}/v1/chat/completions`);
      expect(leftovers()).toBe("");
    } finally {
      for (const server of servers) server.close();
    }
  }, 300_000);

  it("refuses an agent model on this machine below port 1024 before touching Docker", async () => {
    const { loaded, tasks } = project(["greet"], {
      models: [
        {
          provider: "custom",
          protocol: "openai",
          baseURL: "http://localhost/v1",
          id: "local-x",
          price: "free",
        },
      ],
    });
    await expect(
      runAll({ loaded, tasks, secrets: [], docker: { binary: "/nonexistent/docker" } }),
    ).rejects.toThrow(/on this machine at port 80: the sandbox reaches it only on a port of 1024/);
  });

  it("keeps a run's verdict when its cleanup fails, and warns instead of stopping", async () => {
    const { loaded, tasks } = project(["greet"], { repeats: 2 });
    // The real docker CLI, except that removing a network fails.
    const binary = join(work, "docker-without-network-rm");
    writeFileSync(
      binary,
      '#!/bin/sh\nif [ "$1" = network ] && [ "$2" = rm ]; then\n  echo "Error response from daemon: refused by the test: $3" >&2\n  exit 1\nfi\nexec docker "$@"\n',
      { mode: 0o755 },
    );
    const events: RunEvent[] = [];
    try {
      const outcome = await runAll({
        loaded,
        tasks,
        secrets,
        labels,
        concurrency: 1,
        agent: goodAgent,
        docker: { binary },
        onEvent: (e) => events.push(e),
      });
      // Both runs finished and were judged: a leftover network stopped nothing.
      expect(outcome.runs.map((r) => r.verdict.status)).toEqual(["pass", "pass"]);
      const store = new RunStore(loaded.paths.outDir);
      expect(store.read(outcome.runs[0]?.runId ?? "").meta.endedAt).toBeDefined();
      const warnings = events.filter((e) => e.type === "warning");
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toMatchObject({
        runId: outcome.runs[0]?.runId,
        message: expect.stringMatching(/^could not remove shakedown-.*-internal\./),
      });
    } finally {
      const networks = execFileSync(
        "docker",
        ["network", "ls", "-q", "--filter", `label=${LABEL}=${LABEL_VALUE}`],
        { encoding: "utf8" },
      ).trim();
      if (networks !== "") execFileSync("docker", ["network", "rm", ...networks.split("\n")]);
    }
    expect(leftovers()).toBe("");
  }, 300_000);

  it("refuses a concurrency outside 1 to 8 before touching Docker", async () => {
    const { loaded, tasks } = project(["greet"]);
    await expect(runAll({ loaded, tasks, secrets, concurrency: 9 })).rejects.toThrow(
      /concurrency must be 1 to 8/,
    );
  });
});

describe("runAll with an AbortSignal (Docker)", () => {
  it("stops the run in flight, removes its containers, starts no other, and throws ABORTED", async () => {
    const { loaded, tasks } = project(["first", "second"]);
    const controller = new AbortController();
    const started: string[] = [];
    const error = await runAll({
      loaded,
      tasks,
      secrets,
      concurrency: 1,
      labels,
      signal: controller.signal,
      // Waits for the stop, as a real agent's command would be killed by it.
      agent: async (_sandbox, spec) => {
        started.push(spec.taskId);
        controller.abort();
        await new Promise<void>((resolve) => {
          if (spec.signal?.aborted) resolve();
          spec.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return result({ exitReason: "aborted" });
      },
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "ABORTED" });
    expect(started).toEqual(["first"]);
    expect(leftovers()).toBe("");
    // The cut run is saved without endedAt: a run that didn't finish.
    const store = new RunStore(loaded.paths.outDir);
    const listed = store.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.meta?.endedAt).toBeUndefined();
    expect(listed[0]?.verdict).toBeUndefined();
  });
});

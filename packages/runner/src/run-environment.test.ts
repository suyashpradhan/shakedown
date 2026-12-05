import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { HttpExchangeSchema, ShakedownError } from "@shakedown-dev/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sweepStaleResources } from "./cleanup.js";
import { runDocker } from "./docker.js";
import { ensureImage, SANDBOX_IMAGE } from "./images.js";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import { makePlaceholder } from "./proxy.js";
import {
  HOST_LABEL,
  openRunEnvironments,
  PID_LABEL,
  RUN_LABEL,
  RunEnvironment,
  type RunEnvironmentSpec,
} from "./run-environment.js";

// Integration tests against real Docker, offline. The proxy allows
// api.example.test, which doesn't exist, so a request there gets the proxy's
// 502: proof the sandbox reached the proxy over TLS, without the internet.

const TEST_LABELS = { [`${DOCKER_LABEL_PREFIX}.test`]: "run-environment" };
const REAL = "sk_test_fakeRealValueOnlyForRunnerTests0042";
const PLACEHOLDER = makePlaceholder(REAL);
const work = mkdtempSync(join(tmpdir(), "shakedown-run-env-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

let counter = 0;
const newRunId = () => `test-${process.pid}-${Date.now()}-${counter++}`;

function spec(overrides: Partial<RunEnvironmentSpec> = {}): RunEnvironmentSpec {
  return {
    runId: newRunId(),
    proxy: {
      allow: [{ host: "api.example.test", category: "target" }],
      secrets: [
        {
          name: "STRIPE_SECRET_KEY",
          placeholder: PLACEHOLDER,
          value: REAL,
          hosts: ["api.example.test"],
        },
      ],
    },
    env: { STRIPE_SECRET_KEY: PLACEHOLDER },
    labels: TEST_LABELS,
    ...overrides,
  };
}

/** Every container and network carrying this run's label. */
async function leftovers(runId: string): Promise<string[]> {
  const filter = `label=${RUN_LABEL}=${runId}`;
  const containers = await runDocker(["ps", "--all", "--filter", filter, "--format", "{{.Names}}"]);
  const networks = await runDocker(["network", "ls", "--filter", filter, "--format", "{{.Name}}"]);
  return `${containers.stdout}\n${networks.stdout}`.split("\n").filter((line) => line !== "");
}

describe("a run environment, from start to close", () => {
  let run: RunEnvironment;
  const openBefore = openRunEnvironments();

  beforeAll(async () => {
    const workspace = join(work, "fixtures");
    mkdirSync(join(workspace, "scripts"), { recursive: true });
    writeFileSync(join(workspace, "README.md"), "Build the thing.\n");
    writeFileSync(join(workspace, "scripts", "check.sh"), "#!/bin/sh\necho checked\n");
    chmodSync(join(workspace, "scripts", "check.sh"), 0o755);
    run = await RunEnvironment.start(spec({ workspace }));
  }, 900_000);

  afterAll(async () => {
    await run?.close();
  });

  const sh = (script: string, timeoutMs = 30_000) => run.exec(["sh", "-c", script], { timeoutMs });
  /**
   * How many processes in the sandbox have `regex` in their command line. The
   * image has no procps (no pgrep or ps), so it reads /proc. Write the regex so
   * it can't match itself, e.g. "sleep [6]0".
   */
  const running = async (regex: string) => {
    const result = await sh(
      `for p in /proc/[0-9]*; do tr '\\0' ' ' < "$p/cmdline" 2>/dev/null; echo; done | grep -c '${regex}' || true`,
    );
    return Number(result.stdout.trim());
  };

  it("runs commands in the workspace as the agent's user, with no capabilities", async () => {
    const result = await sh("id -u; pwd; grep CapEff /proc/self/status");
    expect(result.stdout.trim().split("\n")).toEqual([
      "1000",
      "/workspace",
      "CapEff:\t0000000000000000",
    ]);
  });

  it("copies the workspace in, owned by the agent, with modes kept", async () => {
    const result = await sh(
      "stat -c '%n %u %a' README.md scripts scripts/check.sh; ./scripts/check.sh; touch new.txt && echo writable",
    );
    expect(result.stdout.trim().split("\n")).toEqual([
      "README.md 1000 644",
      "scripts 1000 755",
      "scripts/check.sh 1000 755",
      "checked",
      "writable",
    ]);
  });

  it("gives the sandbox placeholders, never the real key", async () => {
    const result = await sh("env");
    expect(result.stdout).toContain(`STRIPE_SECRET_KEY=${PLACEHOLDER}`);
    expect(result.stdout).not.toContain(REAL);
  });

  it("reaches allowed hosts through the proxy, and nothing else at all", async () => {
    const result = await sh(
      [
        "curl -s -o /dev/null -w 'allowed %{http_code}\\n' https://api.example.test/v1/ping",
        "curl -s -o /dev/null -w 'blocked %{http_code}\\n' https://blocked.example/",
        // Bypassing the proxy: the internal network has no route out.
        "curl --noproxy '*' -s -o /dev/null --max-time 5 https://1.1.1.1/; echo \"direct exit $?\"",
      ].join("\n"),
    );
    expect(result.stdout.trim().split("\n")).toEqual([
      "allowed 502",
      "blocked 000",
      "direct exit 7",
    ]);
  });

  it("reports a non-zero exit as a result, not an error", async () => {
    expect(await sh("echo out; echo err >&2; exit 3")).toEqual({
      exitCode: 3,
      stdout: "out\n",
      stderr: "err\n",
      timedOut: false,
    });
  });

  it("passes input to the command's stdin, unchanged", async () => {
    const input = '-starts with a dash, has "quotes"\nand a second line\n';
    expect((await run.exec(["cat"], { timeoutMs: 30_000, input })).stdout).toBe(input);
    // Without input, stdin is empty rather than left open.
    expect((await run.exec(["cat"], { timeoutMs: 30_000 })).stdout).toBe("");
  });

  it("stops a command at its time limit, inside the sandbox", async () => {
    const started = Date.now();
    const result = await run.exec(["sleep", "60"], { timeoutMs: 1000 });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
    // Nothing is left running in the sandbox.
    expect(await running("^sleep [6]0")).toBe(0);
  }, 20_000);

  it("stops a command early when told, inside the sandbox, and leaves the sandbox usable", async () => {
    const abort = new AbortController();
    const started = Date.now();
    const result = await run.exec(["sh", "-c", "while true; do echo tick; sleep 0.2; done"], {
      timeoutMs: 60_000,
      onStdout: (chunk) => {
        if (chunk.includes("tick")) abort.abort();
      },
      signal: abort.signal,
    });
    expect(result.stopped).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toContain("tick");
    expect(Date.now() - started).toBeLessThan(15_000);
    // Nothing of the agent's is left running, and the sandbox still takes commands.
    expect(await running("while [t]rue")).toBe(0);
  }, 30_000);

  it("kills a stopped command that ignores SIGTERM, and still calls it stopped, not timed out", async () => {
    const abort = new AbortController();
    // A 3-second limit; the kill comes 5 seconds after the stop, past it.
    const result = await run.exec(
      ["sh", "-c", "trap '' TERM; while true; do echo stubborn; sleep 0.2; done"],
      {
        timeoutMs: 3_000,
        onStdout: (chunk) => {
          if (chunk.includes("stubborn")) abort.abort();
        },
        signal: abort.signal,
      },
    );
    expect(result.stopped).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(await running("while [t]rue")).toBe(0);
  }, 30_000);

  it("copies out a recording of every request, with no real key in it", async () => {
    const out = join(work, "http.jsonl");
    await run.copyRecords(out);
    const text = readFileSync(out, "utf8");
    expect(text).not.toContain(REAL);
    const records = text
      .trim()
      .split("\n")
      .map((line) => HttpExchangeSchema.parse(JSON.parse(line)));
    expect(records.map((r) => r.request.host)).toEqual(
      expect.arrayContaining(["api.example.test", "blocked.example"]),
    );
  });

  it("removes every container and network on close, and closing twice is fine", async () => {
    expect(await leftovers(run.runId)).toHaveLength(4);
    await run.close();
    await run.close();
    expect(await leftovers(run.runId)).toEqual([]);
    expect(openRunEnvironments()).toBe(openBefore);
  }, 60_000);

  it("refuses to run commands once closed", async () => {
    await expect(sh("true")).rejects.toMatchObject({ code: "SANDBOX_FAILED" });
  });
});

describe("start-up failures", () => {
  it("removes whatever it had created when a step fails", async () => {
    const s = spec({ readyTimeoutMs: 1 });
    await expect(RunEnvironment.start(s)).rejects.toMatchObject({ code: "SANDBOX_FAILED" });
    expect(await leftovers(s.runId)).toEqual([]);
  }, 120_000);

  it("refuses a real key in the sandbox's environment before creating anything", async () => {
    const s = spec({ env: { STRIPE_SECRET_KEY: REAL } });
    const error = await RunEnvironment.start(s).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ShakedownError);
    expect(error).toMatchObject({ code: "INTERNAL" });
    expect(String((error as Error).message)).not.toContain(REAL);
    expect(await leftovers(s.runId)).toEqual([]);
  });
});

describe("cleanup when the process is stopped", () => {
  const runnerUrl = new URL("../dist/index.js", import.meta.url).href;

  // A separate Node process starts a run, then gets a signal, the way
  // `shakedown run` would on Ctrl+C or from a process manager.
  it.each([
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const)(
    "on %s, removes its run and exits with %i",
    async (signal, expected) => {
      const s = spec();
      const script = join(work, `child-${signal}.mjs`);
      writeFileSync(
        script,
        `import { installSignalCleanup, RunEnvironment } from ${JSON.stringify(runnerUrl)};
installSignalCleanup();
await RunEnvironment.start(JSON.parse(process.env.SPEC));
console.log("started");
setInterval(() => {}, 1000);
`,
      );
      const child = spawn(process.execPath, [script], {
        env: { ...process.env, SPEC: JSON.stringify(s) },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      await new Promise<void>((resolve, reject) => {
        child.stdout.on("data", (chunk: Buffer) => {
          if (chunk.toString().includes("started")) resolve();
        });
        child.on("exit", () => reject(new Error(`child exited before starting: ${stderr}`)));
      });
      expect(await leftovers(s.runId)).toHaveLength(4);

      const exit = new Promise<number | null>((resolve) =>
        child.on("exit", (code) => resolve(code)),
      );
      child.kill(signal);
      expect(await exit).toBe(expected);
      expect(await leftovers(s.runId)).toEqual([]);
    },
    120_000,
  );
});

describe("sweepStaleResources", () => {
  it("removes resources of a dead process, and keeps live or foreign ones", async () => {
    const { ref } = await ensureImage(SANDBOX_IMAGE);
    // A process that has certainly exited, so its pid is free (or reused, rarely).
    const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
    const id = newRunId();
    const owners = {
      stale: { host: hostname(), pid: String(deadPid) },
      live: { host: hostname(), pid: String(process.pid) },
      foreign: { host: "another-machine.example", pid: String(deadPid) },
    };
    const name = (kind: string) => `shakedown-${id}-${kind}`;
    for (const [kind, owner] of Object.entries(owners)) {
      const labels = [
        `${RUN_LABEL}=${id}`,
        `${HOST_LABEL}=${owner.host}`,
        `${PID_LABEL}=${owner.pid}`,
        ...Object.entries(TEST_LABELS).map(([k, v]) => `${k}=${v}`),
      ].flatMap((label) => ["--label", label]);
      await runDocker(["network", "create", ...labels, name(kind)]);
      await runDocker(["create", "--name", name(`${kind}-c`), ...labels, ref, "true"]);
    }

    try {
      const result = await sweepStaleResources();
      // Another test file's run sweeps on start-up too, and may get to the
      // stale ones first, as a second `shakedown run` on the machine would.
      // What matters: the stale ones are gone, the others stay.
      expect((await leftovers(id)).filter((n) => n.includes("stale"))).toEqual([]);
      for (const kept of ["live", "foreign"]) {
        expect(result.removed.containers).not.toContain(name(`${kept}-c`));
        expect(result.removed.networks).not.toContain(name(kept));
      }
      expect((await leftovers(id)).sort()).toEqual(
        [name("foreign"), name("foreign-c"), name("live"), name("live-c")].sort(),
      );
    } finally {
      await runDocker(["rm", "--force", name("live-c"), name("foreign-c"), name("stale-c")]);
      await runDocker(["network", "rm", name("live"), name("foreign"), name("stale")]);
    }
  }, 120_000);
});

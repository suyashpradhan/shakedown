import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DockerVersion, HostProbe, HostTarget } from "@shakedownhq/runner";
import {
  type ShakedownConfigInput,
  ShakedownConfigSchema,
  ShakedownError,
} from "@shakedownhq/schemas";
import { afterAll, describe, expect, it } from "vitest";
import type { LoadedConfig } from "./config.js";
import { runDoctor } from "./doctor.js";
import { hostTargets, reachabilityChecks, tasksIfAny } from "./reachability.js";
import type { Task } from "./tasks.js";

const work = mkdtempSync(join(tmpdir(), "shakedown-reachability-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function loaded(config: Partial<ShakedownConfigInput>): LoadedConfig {
  return {
    path: join(work, "shakedown.config.ts"),
    config: ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: "a/b" }],
      ...config,
    }),
    paths: { tasksDir: join(work, "no-tasks-here"), outDir: join(work, ".shakedown") },
    hash: "c".repeat(64),
  };
}

function task(target: Record<string, string>, hosts: string[] = []): Task {
  return { manifest: { id: "t", target, hosts } } as unknown as Task;
}

describe("hostTargets", () => {
  it("lists agent models, keys' hosts, allowHosts and tasks, each once, with its port", () => {
    const targets = hostTargets(
      loaded({
        models: [
          { provider: "openrouter", id: "a/b" },
          { provider: "ollama", id: "qwen3-coder", price: "free" },
        ],
        secrets: [{ env: "API_KEY", hosts: ["api.example.com"] }],
        allowHosts: ["api.example.com", "api.staging.internal:8080", "localhost:3000"],
      }),
      [
        task(
          {
            docsUrl: "https://docs.example.com/start",
            openApiUrl: "http://127.0.0.1:4000/openapi.json",
          },
          ["api.example.com", "files.example.com"],
        ),
      ],
    );
    expect(targets).toEqual([
      { host: "openrouter.ai", port: 443 },
      { host: "localhost", port: 11434 },
      { host: "api.example.com", port: 443 },
      { host: "api.staging.internal", port: 8080 },
      { host: "localhost", port: 3000 },
      { host: "docs.example.com", port: 443 },
      { host: "localhost", port: 4000 },
      { host: "files.example.com", port: 443 },
    ]);
  });

  it("leaves out the helper model: Shakedown's own calls leave from this machine", () => {
    const targets = hostTargets(
      loaded({ helperModel: { provider: "ollama", id: "qwen3-coder", price: "free" } }),
    );
    expect(targets).toEqual([{ host: "openrouter.ai", port: 443 }]);
  });

  it("tries a localhost key's server on its allowHosts port, never on 443", () => {
    const targets = hostTargets(
      loaded({
        secrets: [{ env: "TEAM_API_KEY", hosts: ["localhost", "127.0.0.1"] }],
        allowHosts: ["localhost:4010"],
      }),
    );
    expect(targets).toEqual([
      { host: "openrouter.ai", port: 443 },
      { host: "localhost", port: 4010 },
    ]);
  });

  it("leaves out a task's localhost host, which has no port", () => {
    expect(hostTargets(loaded({}), [task({}, ["localhost"])])).toEqual([
      { host: "openrouter.ai", port: 443 },
    ]);
  });
});

describe("tasksIfAny", () => {
  it("is empty when the tasks don't load: doctor doesn't check tasks", () => {
    expect(tasksIfAny(loaded({}))).toEqual([]);
  });
});

describe("reachabilityChecks", () => {
  const checks = (probes: HostProbe[]) => reachabilityChecks(probes);

  it("passes the hosts that answered in one line", () => {
    expect(
      checks([
        { host: "openrouter.ai", port: 443, outcome: "reachable" },
        { host: "localhost", port: 3000, outcome: "reachable" },
      ]),
    ).toEqual([
      { status: "pass", summary: "Reachable from Docker: openrouter.ai, localhost:3000" },
    ]);
  });

  it("points a name that doesn't resolve at the VPN", () => {
    const [check] = checks([{ host: "api.staging.internal", port: 8080, outcome: "dns-failed" }]);
    expect(check).toMatchObject({
      status: "warn",
      summary: "api.staging.internal:8080: the name doesn't resolve from Docker",
    });
    expect(check?.hint).toMatch(
      /Check the spelling\. If api\.staging\.internal is only on a VPN or private DNS, connect the VPN/,
    );
    expect(check?.hint).toContain("daemon.json");
  });

  it("says nothing listens on this machine, with the Linux 0.0.0.0 note", () => {
    const [check] = checks([{ host: "localhost", port: 3000, outcome: "refused" }]);
    expect(check).toMatchObject({
      status: "warn",
      summary: "localhost:3000: nothing listens on port 3000 on this machine",
    });
    expect(check?.hint).toContain("0.0.0.0");
  });

  it("says a remote host refused the port", () => {
    const [check] = checks([{ host: "api.example.com", port: 8443, outcome: "refused" }]);
    expect(check?.summary).toBe(
      "api.example.com:8443: api.example.com refused the connection on port 8443",
    );
    expect(check?.hint).toContain("Check the port in the config");
  });

  it("says a host never answered, naming a firewall or a VPN Docker bypasses", () => {
    const [check] = checks([
      { host: "10.1.2.3", port: 443, outcome: "no-answer", detail: "timed out" },
    ]);
    expect(check).toMatchObject({
      status: "warn",
      summary: "10.1.2.3: no answer within 5s (timed out)",
    });
    expect(check?.hint).toMatch(/firewall.*VPN/);
  });

  it("lists failures after the passing line, in the order probed", () => {
    expect(
      checks([
        { host: "b.example.com", port: 443, outcome: "dns-failed" },
        { host: "a.example.com", port: 443, outcome: "reachable" },
        { host: "c.example.com", port: 443, outcome: "no-answer" },
      ]).map((c) => c.summary.split(":")[0]),
    ).toEqual(["Reachable from Docker", "b.example.com", "c.example.com"]);
  });
});

describe("runDoctor's host check", () => {
  const linuxEngine = async (): Promise<DockerVersion> => ({
    client: { version: "29.9.3", context: undefined },
    server: { version: "29.9.3", apiVersion: "1.56", os: "linux", arch: "arm64" },
  });
  const dir = mkdtempSync(join(work, "project-"));
  writeFileSync(
    join(dir, "shakedown.config.mjs"),
    'export default { models: [{ provider: "openrouter", id: "a/b" }], allowHosts: ["localhost:3000"] };\n',
  );
  const base = { cwd: dir, env: { OPENROUTER_API_KEY: "sk-or-fake" }, probeDocker: linuxEngine };

  it("asks the probe about each host and reports what it found", async () => {
    let asked: readonly HostTarget[] = [];
    const checks = await runDoctor({
      ...base,
      probeImage: async () => true,
      probeHosts: async (targets) => {
        asked = targets;
        return [
          { host: "openrouter.ai", port: 443, outcome: "reachable" },
          { host: "localhost", port: 3000, outcome: "refused" },
        ];
      },
    });
    expect(asked).toEqual([
      { host: "openrouter.ai", port: 443 },
      { host: "localhost", port: 3000 },
    ]);
    expect(checks.slice(-2).map((c) => [c.status, c.summary])).toEqual([
      ["pass", "Reachable from Docker: openrouter.ai"],
      ["warn", "localhost:3000: nothing listens on port 3000 on this machine"],
    ]);
  });

  it("includes the tasks' hosts when the tasks load", async () => {
    const project = mkdtempSync(join(work, "with-tasks-"));
    writeFileSync(
      join(project, "shakedown.config.mjs"),
      'export default { models: [{ provider: "openrouter", id: "a/b" }] };\n',
    );
    const taskDir = join(project, "tasks", "greet");
    mkdirSync(taskDir, { recursive: true });
    writeFileSync(
      join(taskDir, "task.yaml"),
      `id: greet
title: Call the staging API
version: 1
target:
  docsUrl: https://docs.example.com/
difficulty: easy
timeoutSec: 60
maxSteps: 20
hosts: [api.staging.internal]
checks:
  - id: called
    description: It called the API.
    type: httpRequestMade
    host: api.staging.internal
    pathPattern: ^/v1
`,
    );
    writeFileSync(join(taskDir, "prompt.md"), "Call the staging API.\n");
    let asked: readonly HostTarget[] = [];
    await runDoctor({
      ...base,
      cwd: project,
      probeImage: async () => true,
      probeHosts: async (targets) => {
        asked = targets;
        return [];
      },
    });
    expect(asked).toEqual([
      { host: "openrouter.ai", port: 443 },
      { host: "docs.example.com", port: 443 },
      { host: "api.staging.internal", port: 443 },
    ]);
  });

  it("skips the check until the proxy image is built, without building it", async () => {
    let probed = false;
    const checks = await runDoctor({
      ...base,
      probeImage: async () => false,
      probeHosts: async () => {
        probed = true;
        return [];
      },
    });
    expect(probed).toBe(false);
    expect(checks.at(-1)).toEqual({
      status: "skip",
      summary: "Hosts: checked once the proxy image is built",
    });
  });

  it("warns, rather than failing, when the probe itself can't run", async () => {
    const checks = await runDoctor({
      ...base,
      probeImage: async () => true,
      probeHosts: async () => {
        throw new ShakedownError(
          "DOCKER_UNAVAILABLE",
          "the reachability probe failed: no space left",
          {
            hint: "Free some disk space.",
          },
        );
      },
    });
    expect(checks.at(-1)).toEqual({
      status: "warn",
      summary: "Hosts: not checked: the reachability probe failed: no space left",
      hint: "Free some disk space.",
    });
  });
});

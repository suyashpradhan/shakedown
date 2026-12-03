import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DockerVersion, imageRef, PROXY_IMAGE } from "@shakedown-dev/runner";
import { ShakedownError } from "@shakedown-dev/schemas";
import { afterAll, describe, expect, it } from "vitest";
import { compareVersions, runDoctor } from "./doctor.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "shakedown-doctor-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function project(files: Record<string, string>): string {
  const dir = join(root, `p${counter++}`);
  mkdirSync(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}
const CONFIG = `export default {
  models: [{ provider: "openrouter", id: "anthropic/claude-sonnet-5-5" }],
  secrets: [{ env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"] }],
};`;

const linuxEngine = async (): Promise<DockerVersion> => ({
  client: { version: "29.9.3", context: "desktop-linux" },
  server: { version: "29.9.3", apiVersion: "1.56", os: "linux", arch: "arm64" },
});

const imagePresent = async () => true;

const goodEnv = { OPENROUTER_API_KEY: "sk-or-fake", STRIPE_SECRET_KEY: "sk_test_fake" };

describe("runDoctor", () => {
  it("passes everything on a ready machine, naming where each key came from", async () => {
    const cwd = project({
      "shakedown.config.mjs": CONFIG,
      ".env": "STRIPE_SECRET_KEY=sk_test_fake\n",
    });
    const checks = await runDoctor({
      cwd,
      env: { OPENROUTER_API_KEY: "sk-or-fake" },
      nodeVersion: "22.18.0",
      probeDocker: linuxEngine,
      probeImage: imagePresent,
    });
    expect(checks.map((c) => [c.status, c.summary])).toEqual([
      ["pass", "Node.js 22.18.0"],
      ["pass", "Docker 29.9.3, context desktop-linux, engine 29.9.3 linux/arm64"],
      ["pass", `Proxy image ${imageRef(PROXY_IMAGE)}`],
      ["pass", "Config shakedown.config.mjs: 1 model, 1 agent, 1 repeat"],
      ["pass", "OPENROUTER_API_KEY is set (from shell), scoped to openrouter.ai"],
      ["pass", "STRIPE_SECRET_KEY is set (from .env), scoped to api.stripe.com"],
    ]);
  });

  it("fails on a Node older than the minimum", async () => {
    const [node] = await runDoctor({
      cwd: project({}),
      nodeVersion: "22.17.1",
      probeDocker: linuxEngine,
    });
    expect(node).toMatchObject({ status: "fail", category: "environment" });
    expect(node?.hint).toContain("22.18.0");
  });

  it("reports Docker being down as a failed check, and keeps checking the rest", async () => {
    const down = async (): Promise<DockerVersion> => {
      throw new ShakedownError("DOCKER_UNAVAILABLE", "cannot reach the Docker engine", {
        hint: "Start Docker",
      });
    };
    const cwd = project({ "shakedown.config.mjs": CONFIG });
    const checks = await runDoctor({ cwd, env: goodEnv, nodeVersion: "24.0.0", probeDocker: down });
    expect(checks[1]).toEqual({
      status: "fail",
      summary: "cannot reach the Docker engine",
      hint: "Start Docker",
      category: "environment",
    });
    expect(checks[2]).toMatchObject({
      status: "skip",
      summary: "Images: checked once Docker is reachable",
    });
    expect(checks.slice(3).every((c) => c.status === "pass")).toBe(true);
  });

  it("lets unexpected errors through: they are bugs, not findings", async () => {
    const broken = async (): Promise<DockerVersion> => {
      throw new TypeError("undefined is not a function");
    };
    await expect(runDoctor({ cwd: project({}), probeDocker: broken })).rejects.toThrow(TypeError);
  });

  it("warns, without failing, when the proxy image isn't built yet", async () => {
    const checks = await runDoctor({
      cwd: project({}),
      probeDocker: linuxEngine,
      probeImage: async () => false,
    });
    expect(checks[2]).toMatchObject({
      status: "warn",
      summary: expect.stringContaining("not built yet"),
    });
    expect(checks[2]?.category).toBeUndefined();
  });

  it("fails on an engine running Windows containers", async () => {
    const windows = async (): Promise<DockerVersion> => ({
      client: { version: "29.0.0", context: undefined },
      server: { version: "29.0.0", apiVersion: "1.56", os: "windows", arch: "amd64" },
    });
    const [, docker] = await runDoctor({ cwd: project({}), probeDocker: windows });
    expect(docker?.status).toBe("fail");
    expect(docker?.summary).toContain("needs Linux containers");
  });

  it("skips the key checks when there is no config", async () => {
    const checks = await runDoctor({
      cwd: project({}),
      probeDocker: linuxEngine,
      probeImage: imagePresent,
    });
    expect(checks.slice(3).map((c) => c.status)).toEqual(["fail", "skip"]);
    expect(checks[3]?.category).toBe("config");
  });

  it("reports each missing or live key on its own line, never showing a value", async () => {
    const cwd = project({ "shakedown.config.mjs": CONFIG });
    const live = "sk_live_fakeButLooksReal";
    const checks = await runDoctor({
      cwd,
      env: { STRIPE_SECRET_KEY: live },
      probeDocker: linuxEngine,
    });
    const keys = checks.slice(4);
    expect(keys.map((c) => [c.status, c.summary])).toEqual([
      ["fail", "OPENROUTER_API_KEY is not set"],
      ["fail", "STRIPE_SECRET_KEY holds a live Stripe key (from shell)"],
    ]);
    expect(JSON.stringify(checks)).not.toContain(live);
  });
});

describe("compareVersions", () => {
  it.each([
    ["22.18.0", "22.18.0", 0],
    ["22.18.1", "22.18.0", 1],
    ["22.9.0", "22.18.0", -1], // numeric, not string, comparison
    ["24.0.0", "22.18.0", 1],
    ["22.18", "22.18.0", 0],
  ])("%s vs %s", (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b))).toBe(sign);
  });
});

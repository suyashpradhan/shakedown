import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type DockerVersion,
  type HostProbe,
  type HostTarget,
  imageRef,
  OPENCODE_VERSION,
  PROXY_IMAGE,
  SANDBOX_IMAGE,
} from "@shakedownhq/runner";
import { ShakedownError } from "@shakedownhq/schemas";
import { afterAll, describe, expect, it } from "vitest";
import { accessNote, compareVersions, type DoctorCheck, runDoctor } from "./doctor.js";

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
  models: [{ provider: "openrouter", id: "anthropic/claude-sonnet-5.5" }],
  secrets: [{ env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"] }],
};`;

const linuxEngine = async (): Promise<DockerVersion> => ({
  client: { version: "29.9.3", context: "desktop-linux" },
  server: { version: "29.9.3", apiVersion: "1.56", os: "linux", arch: "arm64" },
});

const imagePresent = async () => true;

/** Every host answers. */
const allReachable = async (targets: readonly HostTarget[]): Promise<HostProbe[]> =>
  targets.map((t) => ({ ...t, outcome: "reachable" as const }));

/** The checks whose summary starts with `prefix`, so tests don't depend on line positions. */
function named(checks: DoctorCheck[], prefix: string): DoctorCheck[] {
  return checks.filter((c) => c.summary.startsWith(prefix));
}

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
      probeHosts: allReachable,
    });
    expect(checks.map((c) => [c.status, c.summary])).toEqual([
      ["pass", "Node.js 22.18.0"],
      ["pass", "Docker 29.9.3, context desktop-linux, engine 29.9.3 linux/arm64"],
      ["pass", `Proxy image ${imageRef(PROXY_IMAGE)}`],
      ["pass", `Sandbox image ${imageRef(SANDBOX_IMAGE)} (OpenCode ${OPENCODE_VERSION})`],
      ["pass", "Config shakedown.config.mjs: 1 model, 1 agent, 1 repeat"],
      ["pass", "OPENROUTER_API_KEY is set (from shell), scoped to openrouter.ai"],
      [
        "pass",
        "STRIPE_SECRET_KEY is set (from .env), scoped to api.stripe.com, read-only (GET, HEAD, OPTIONS)",
      ],
      ["pass", "Reachable from Docker: openrouter.ai, api.stripe.com"],
    ]);
  });

  it("names the product behind the engine when Docker says (ADR 0072)", async () => {
    const podman = async (): Promise<DockerVersion> => ({
      client: { version: "29.9.3", context: undefined },
      server: {
        version: "6.2.1",
        apiVersion: "1.41",
        os: "linux",
        arch: "arm64",
        product: "Podman 6.2.1",
      },
    });
    const checks = await runDoctor({
      cwd: project({ "shakedown.config.mjs": CONFIG }),
      env: goodEnv,
      nodeVersion: "22.18.0",
      probeDocker: podman,
      probeImage: imagePresent,
      probeHosts: allReachable,
    });
    expect(named(checks, "Docker").map((c) => [c.status, c.summary])).toEqual([
      ["pass", "Docker 29.9.3, engine 6.2.1 linux/arm64 (Podman 6.2.1)"],
    ]);
  });

  it("names a config outside the current folder by its absolute path", async () => {
    const elsewhere = project({ "shakedown.config.mjs": CONFIG });
    const configPath = join(elsewhere, "shakedown.config.mjs");
    const checks = await runDoctor({
      cwd: project({}),
      configPath,
      env: goodEnv,
      probeDocker: linuxEngine,
      probeImage: imagePresent,
      probeHosts: allReachable,
    });
    expect(named(checks, "Config")[0]?.summary).toBe(
      `Config ${configPath}: 1 model, 1 agent, 1 repeat`,
    );
  });

  it("fails on a Node older than the minimum", async () => {
    const [node] = await runDoctor({
      cwd: project({}),
      nodeVersion: "22.17.1",
      probeDocker: linuxEngine,
      probeImage: imagePresent,
      probeHosts: allReachable,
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
    expect(checks.slice(3, -1).every((c) => c.status === "pass")).toBe(true);
    expect(checks.at(-1)).toEqual({
      status: "skip",
      summary: "Hosts: checked once Docker is reachable",
    });
  });

  it("lets unexpected errors through: they are bugs, not findings", async () => {
    const broken = async (): Promise<DockerVersion> => {
      throw new TypeError("undefined is not a function");
    };
    await expect(runDoctor({ cwd: project({}), probeDocker: broken })).rejects.toThrow(TypeError);
  });

  it("warns, without failing, about each image that isn't built yet", async () => {
    const sandboxRef = imageRef(SANDBOX_IMAGE);
    const checks = await runDoctor({
      cwd: project({}),
      probeDocker: linuxEngine,
      probeImage: async (ref) => ref !== sandboxRef,
      probeHosts: allReachable,
    });
    expect(named(checks, "Proxy image")).toMatchObject([{ status: "pass" }]);
    const [sandbox] = named(checks, "Sandbox image");
    expect(sandbox).toMatchObject({
      status: "warn",
      summary: expect.stringContaining("is not built yet"),
      hint: expect.stringContaining("~780 MB"),
    });
    expect(sandbox?.category).toBeUndefined();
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
      probeHosts: allReachable,
    });
    const [config, keys] = checks.slice(-2);
    expect([config?.status, keys?.status]).toEqual(["fail", "skip"]);
    expect(config?.category).toBe("config");
    expect(keys?.summary).toMatch(/^Keys and hosts:/);
  });

  it("reports each missing or live key on its own line, never showing a value", async () => {
    const cwd = project({ "shakedown.config.mjs": CONFIG });
    const live = "sk_live_fakeButLooksReal";
    const checks = await runDoctor({
      cwd,
      env: { STRIPE_SECRET_KEY: live },
      probeDocker: linuxEngine,
      probeImage: imagePresent,
      probeHosts: allReachable,
    });
    const keys = checks.filter((c) => c.summary.includes("_KEY"));
    expect(keys.map((c) => [c.status, c.summary])).toEqual([
      ["fail", "OPENROUTER_API_KEY is not set"],
      ["fail", "STRIPE_SECRET_KEY holds a live Stripe key (from shell)"],
    ]);
    expect(JSON.stringify(checks)).not.toContain(live);
  });
});

describe("accessNote (ADR 0069)", () => {
  it("says read-only only when nothing but reads is allowed", () => {
    expect(accessNote("any")).toBe("");
    expect(accessNote(["GET", "HEAD", "OPTIONS"])).toBe(", read-only (GET, HEAD, OPTIONS)");
    expect(accessNote(["GET", "POST"])).toBe(", limited to GET, POST");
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

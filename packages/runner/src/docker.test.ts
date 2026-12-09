import { ShakedownError } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import {
  dockerUnavailableHint,
  dockerVersion,
  engineProduct,
  IN_CONTAINER_ENV,
  runDocker,
} from "./docker.js";

// Integration tests: these run the real docker CLI against the real engine,
// so Docker must be running (it is on CI's ubuntu runners).

async function rejection(promise: Promise<unknown>): Promise<ShakedownError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ShakedownError) return error;
    throw error;
  }
  throw new Error("expected a ShakedownError");
}

describe("dockerVersion (real Docker)", () => {
  it("reports the CLI, the engine and that the engine runs Linux containers", async () => {
    const version = await dockerVersion();
    expect(version.client.version).toMatch(/^\d+\.\d+/);
    expect(version.server.apiVersion).toMatch(/^\d+\.\d+$/);
    expect(version.server.os).toBe("linux");
  });

  it("says the engine is unreachable, and why, when DOCKER_HOST points nowhere", async () => {
    const env = { ...process.env, DOCKER_HOST: "unix:///nonexistent/docker.sock" };
    const error = await rejection(dockerVersion({ env }));
    expect(error.code).toBe("DOCKER_UNAVAILABLE");
    expect(error.category).toBe("environment");
    expect(error.message).toContain("cannot reach the Docker engine");
    expect(error.message).toContain("/nonexistent/docker.sock");
    expect(error.hint).toContain("docker context ls");
  });

  it("says the CLI is missing when it isn't on PATH", async () => {
    const error = await rejection(dockerVersion({ binary: "docker-that-does-not-exist" }));
    expect(error.code).toBe("DOCKER_UNAVAILABLE");
    expect(error.message).toContain("not found");
  });

  it("rejects output that isn't what `docker version` prints", async () => {
    // `echo` stands in for a broken docker binary: it prints its arguments.
    const error = await rejection(dockerVersion({ binary: "echo" }));
    expect(error.message).toContain("unexpected output");
  });
});

describe("runDocker", () => {
  it("resolves with a non-zero exit code instead of throwing", async () => {
    const result = await runDocker(["inspect", "shakedown-no-such-object-7f3a"]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toLowerCase()).toContain("no such object");
  });

  it("passes arguments verbatim, with no shell to interpret them", async () => {
    // With a shell, `$(...)` and `;` would run commands. Here they're plain text.
    const tricky = "a; echo pwned $(whoami) `id` | cat";
    const result = await runDocker([tricky], { binary: "echo" });
    expect(result.stdout).toBe(`${tricky}\n`);
  });

  it("kills a hung command and says so", async () => {
    const error = await rejection(runDocker(["5"], { binary: "sleep", timeoutMs: 200 }));
    expect(error.code).toBe("DOCKER_UNAVAILABLE");
    expect(error.message).toContain("did not finish within 0.2s");
  });
});

describe("engineProduct", () => {
  const server = (extra: Record<string, unknown>) => ({
    Version: "1",
    ApiVersion: "1",
    Os: "linux",
    Arch: "arm64",
    ...extra,
  });

  it.each([
    [
      "Docker Desktop, without its build number",
      server({ Platform: { Name: "Docker Desktop 4.100.1 (247138)" } }),
      "desktop-linux",
      "Docker Desktop 4.100.1",
    ],
    [
      "Podman, by its engine component",
      server({
        Platform: { Name: "linux/arm64/fedora-45" },
        Components: [{ Name: "Podman Engine", Version: "6.2.1" }],
      }),
      "default",
      "Podman 6.2.1",
    ],
    [
      "OrbStack, by its kernel",
      server({
        KernelVersion: "6.17.8-orbstack-00308",
        Platform: { Name: "Docker Engine - Community" },
      }),
      "orbstack",
      "OrbStack",
    ],
    [
      "Colima, by its context",
      server({ Platform: { Name: "Docker Engine - Community" } }),
      "colima",
      "Colima",
    ],
    ["a named Colima profile", server({}), "colima-work", "Colima"],
    ["Rancher Desktop, by its context", server({}), "rancher-desktop", "Rancher Desktop"],
    [
      "Docker Engine on Linux, by its platform",
      server({ Platform: { Name: "Docker Engine - Community" } }),
      "default",
      "Docker Engine - Community",
    ],
  ])("names %s", (_what, raw, context, expected) => {
    expect(engineProduct(raw, context)).toBe(expected);
  });

  it("says nothing when nothing says", () => {
    expect(engineProduct(server({ Platform: null, Components: null }), undefined)).toBeUndefined();
    expect(engineProduct(server({ Platform: { Name: " " } }), undefined)).toBeUndefined();
  });

  it("takes a context only named like Colima for what its platform says", () => {
    const engine = server({ Platform: { Name: "Docker Engine - Community" } });
    expect(engineProduct(engine, "colimabuild")).toBe("Docker Engine - Community");
  });
});

describe("dockerUnavailableHint", () => {
  it("says to start Docker on a host, and to mount the socket in Shakedown's image (ADR 0076)", () => {
    expect(dockerUnavailableHint({})).toMatch(/^Start Docker and retry/);
    expect(dockerUnavailableHint({ [IN_CONTAINER_ENV]: "1" })).toContain(
      "-v /var/run/docker.sock:/var/run/docker.sock",
    );
  });
});

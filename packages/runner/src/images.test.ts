import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  baseImage,
  ensureImage,
  imageExists,
  imageRef,
  PROXY_IMAGE,
  SANDBOX_IMAGE,
} from "./images.js";

describe.each([PROXY_IMAGE, SANDBOX_IMAGE])("$name", (spec) => {
  // The tag hashes only the listed files. A file added to the folder but not
  // to the list would change the image without changing its tag, and a stale
  // image would be reused. Test files are excluded from the build (.dockerignore).
  it("lists every file in its build folder, so the tag covers all of them", () => {
    const onDisk = readdirSync(spec.dir).filter(
      (name) => !name.startsWith("test_") && name !== "__pycache__",
    );
    expect([...spec.files].sort()).toEqual(onDisk.sort());
  });

  it("has a tag of its name and 12 hex characters", () => {
    expect(imageRef(spec)).toMatch(new RegExp(`^${spec.name}:[0-9a-f]{12}$`));
  });
});

describe("finding an image", () => {
  // An engine that can't be reached: a socket that doesn't exist. DOCKER_HOST
  // takes precedence over the active context.
  const unreachable = {
    env: {
      ...process.env,
      DOCKER_CONTEXT: "",
      DOCKER_HOST: "unix:///nonexistent/shakedown-test.sock",
    },
  };

  it("says Docker is unreachable, rather than trying to build", async () => {
    const error = await ensureImage(PROXY_IMAGE, unreachable).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "DOCKER_UNAVAILABLE",
      message: expect.stringContaining("cannot reach the Docker engine"),
      hint: expect.stringContaining("Start Docker"),
    });
  });

  it("answers no for an image that isn't there", async () => {
    expect(await imageExists("shakedown-test-missing:000000000000")).toBe(false);
  });
});

describe("baseImage", () => {
  it("writes the FROM image out in full, so `podman pull` needs no short-name lookup", () => {
    expect(baseImage(PROXY_IMAGE)).toMatch(
      /^docker\.io\/mitmproxy\/mitmproxy:[\d.]+@sha256:[0-9a-f]{64}$/,
    );
    expect(baseImage(SANDBOX_IMAGE)).toMatch(/^docker\.io\/library\/node:\S+@sha256:[0-9a-f]{64}$/);
  });

  it("leaves an image on another registry as it is", () => {
    const dir = mkdtempSync(join(tmpdir(), "shakedown-base-"));
    for (const from of ["ghcr.io/acme/tool:1", "localhost:5000/tool", "localhost/tool"]) {
      writeFileSync(join(dir, "Dockerfile"), `# syntax\nFROM ${from} AS build\n`);
      expect(baseImage({ name: "t", dir, files: [] })).toBe(from);
    }
  });
});

// A stand-in for the docker CLI: the image is missing, `version` reports the
// engine given, and `build` records DOCKER_BUILDKIT, then fails as given.
function fakeDocker(engine: "podman" | "docker-desktop", buildError: string) {
  const dir = mkdtempSync(join(tmpdir(), "shakedown-fake-docker-"));
  const server =
    engine === "podman"
      ? { Components: [{ Name: "Podman Engine", Version: "6.2.1" }] }
      : { Platform: { Name: "Docker Desktop 4.100.1 (123)" } };
  const version = JSON.stringify({
    Client: { Version: "29.0.0", Context: "default" },
    Server: { Version: "6.2.1", ApiVersion: "1.41", Os: "linux", Arch: "arm64", ...server },
  });
  writeFileSync(join(dir, "version.json"), version);
  const binary = join(dir, "docker");
  writeFileSync(
    binary,
    `#!/bin/sh
case "$1" in
  image) echo "Error: No such image: $4" >&2; exit 1 ;;
  version) cat "${dir}/version.json" ;;
  build) printf '%s' "\${DOCKER_BUILDKIT-unset}" > "${dir}/buildkit"; echo "${buildError}" >&2; exit 1 ;;
esac
`,
  );
  chmodSync(binary, 0o755);
  return { binary, buildkit: () => readFileSync(join(dir, "buildkit"), "utf8") };
}

describe("building on Podman (ADR 0072)", () => {
  const env = { ...process.env, DOCKER_BUILDKIT: undefined };

  it("builds with Podman's own builder, not a BuildKit container", async () => {
    const docker = fakeDocker("podman", "Error: network unreachable");
    await ensureImage(PROXY_IMAGE, { binary: docker.binary, env }).catch(() => undefined);
    expect(docker.buildkit()).toBe("0");
  });

  it("leaves BuildKit alone on Docker", async () => {
    const docker = fakeDocker("docker-desktop", "Error: network unreachable");
    await ensureImage(PROXY_IMAGE, { binary: docker.binary, env }).catch(() => undefined);
    expect(docker.buildkit()).toBe("unset");
  });

  it("names the `podman pull` that gets past a refused Docker Hub login", async () => {
    const refused =
      "unable to retrieve auth token: invalid username/password: unauthorized: incorrect username or password";
    const docker = fakeDocker("podman", refused);
    const error = await ensureImage(PROXY_IMAGE, { binary: docker.binary, env }).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({
      code: "IMAGE_BUILD_FAILED",
      hint: expect.stringContaining(`podman pull ${baseImage(PROXY_IMAGE)}`),
    });
  });

  it("gives the network hint for other failures, and on Docker", async () => {
    for (const [engine, message] of [
      ["podman", "Error: network unreachable"],
      ["docker-desktop", "unauthorized: incorrect username or password"],
    ] as const) {
      const docker = fakeDocker(engine, message);
      const error = await ensureImage(PROXY_IMAGE, { binary: docker.binary, env }).catch(
        (e: unknown) => e,
      );
      expect(error).toMatchObject({ hint: expect.stringContaining("network connection") });
    }
  });
});

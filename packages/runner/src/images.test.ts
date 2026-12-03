import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ensureImage, imageExists, imageRef, PROXY_IMAGE, SANDBOX_IMAGE } from "./images.js";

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

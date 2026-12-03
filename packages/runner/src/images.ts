import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ShakedownError } from "@shakedown-dev/schemas";
import { type DockerCliOptions, runDocker } from "./docker.js";
import { DOCKER_LABEL_PREFIX } from "./labels.js";

/** A Docker image Shakedown builds from files shipped in this package. */
export interface ImageSpec {
  /** Repository name, e.g. `shakedown-proxy`. */
  name: string;
  /** The build context. */
  dir: string;
  /** Every file the build reads. Their contents decide the tag. */
  files: readonly string[];
}

const imagesDir = fileURLToPath(new URL("../images/", import.meta.url));

export const PROXY_IMAGE: ImageSpec = {
  name: "shakedown-proxy",
  dir: join(imagesDir, "proxy"),
  files: ["Dockerfile", ".dockerignore", "shakedown_proxy.py"],
};

export const SANDBOX_IMAGE: ImageSpec = {
  name: "shakedown-sandbox",
  dir: join(imagesDir, "sandbox"),
  files: ["Dockerfile"],
};

/**
 * `name:<hash of the build files>`. Changing the Dockerfile or the addon
 * changes the tag, so a stale image is never mistaken for the current one,
 * and an unchanged image is never rebuilt.
 */
export function imageRef(spec: ImageSpec): string {
  const hash = createHash("sha256");
  for (const file of [...spec.files].sort()) {
    hash.update(`${file}\0`);
    hash.update(readFileSync(join(spec.dir, file)));
    hash.update("\0");
  }
  return `${spec.name}:${hash.digest("hex").slice(0, 12)}`;
}

export async function imageExists(ref: string, options: DockerCliOptions = {}): Promise<boolean> {
  const result = await runDocker(["image", "inspect", "--format", "{{.Id}}", ref], options);
  return result.exitCode === 0;
}

/**
 * Builds the image unless it already exists. The first build downloads the
 * base image, so it can take a minute or two.
 *
 * @throws ShakedownError `IMAGE_BUILD_FAILED`, or `DOCKER_UNAVAILABLE`
 */
export async function ensureImage(
  spec: ImageSpec,
  options: DockerCliOptions = {},
): Promise<{ ref: string; built: boolean }> {
  const ref = imageRef(spec);
  if (await imageExists(ref, options)) {
    return { ref, built: false };
  }
  const result = await runDocker(
    ["build", "--tag", ref, "--label", `${DOCKER_LABEL_PREFIX}.image=${spec.name}`, spec.dir],
    { timeoutMs: 10 * 60_000, ...options },
  );
  if (result.exitCode !== 0) {
    const tail = result.stderr.trim().split("\n").slice(-5).join("\n");
    throw new ShakedownError("IMAGE_BUILD_FAILED", `building ${ref} failed:\n${tail}`, {
      hint: "Check your network connection (the base image is downloaded from Docker Hub) and retry.",
    });
  }
  return { ref, built: true };
}

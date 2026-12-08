import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ShakedownError } from "@shakedownhq/schemas";
import { type DockerCliOptions, dockerVersion, runDocker } from "./docker.js";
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
  files: ["Dockerfile", "env-proxy.cjs", "local-forward.cjs"],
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

/** How the CLI says an image isn't there: Docker, and Podman's docker-compatible CLI. */
const NO_SUCH_IMAGE = /no such image|image not known/i;

/**
 * Whether the image is present. Only "no such image" means no: any other
 * failure (above all, an engine that isn't running) is an error, not a
 * reason to start building.
 *
 * @throws ShakedownError `DOCKER_UNAVAILABLE` if the engine can't be reached
 */
export async function imageExists(ref: string, options: DockerCliOptions = {}): Promise<boolean> {
  const result = await runDocker(["image", "inspect", "--format", "{{.Id}}", ref], options);
  if (result.exitCode === 0) return true;
  if (NO_SUCH_IMAGE.test(result.stderr)) return false;
  // Something else went wrong. dockerVersion explains an unreachable engine
  // precisely (which context, and why); if the engine is fine, say what failed.
  await dockerVersion(options);
  throw new ShakedownError(
    "DOCKER_UNAVAILABLE",
    `\`docker image inspect ${ref}\` failed: ${result.stderr.trim().split("\n")[0] ?? `exit ${result.exitCode}`}`,
    { hint: "Run `shakedown doctor` to check Docker, then retry." },
  );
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
  const podman = (await dockerVersion(options)).server.product?.startsWith("Podman") === true;
  const result = await runDocker(
    ["build", "--tag", ref, "--label", `${DOCKER_LABEL_PREFIX}.image=${spec.name}`, spec.dir],
    {
      timeoutMs: 10 * 60_000,
      ...options,
      // Podman builds with its own builder behind the classic build API.
      // Through BuildKit, the CLI would start a separate builder container,
      // which keeps a second copy of every layer (ADR 0072).
      ...(podman ? { env: { ...(options.env ?? process.env), DOCKER_BUILDKIT: "0" } } : {}),
    },
  );
  if (result.exitCode !== 0) {
    const tail = result.stderr.trim().split("\n").slice(-5).join("\n");
    throw new ShakedownError("IMAGE_BUILD_FAILED", `building ${ref} failed:\n${tail}`, {
      hint:
        podman && REFUSED_LOGIN.test(result.stderr)
          ? `Docker Hub refused the login the docker CLI passed to Podman (often Docker Desktop's). Pull the base image with Podman's own login, then retry: podman pull ${baseImage(spec)}`
          : "Check your network connection (the base image is downloaded from Docker Hub) and retry.",
    });
  }
  return { ref, built: true };
}

/** How a registry says it refused the credentials it was sent. */
const REFUSED_LOGIN = /incorrect username or password|unauthorized/i;

/**
 * The image the Dockerfile builds `FROM`, written out in full
 * (`docker.io/library/node:…`), so `podman pull` needs no short-name lookup.
 */
export function baseImage(spec: ImageSpec): string {
  const dockerfile = readFileSync(join(spec.dir, "Dockerfile"), "utf8");
  const from = /^FROM\s+(\S+)/m.exec(dockerfile)?.[1];
  if (from === undefined) {
    throw new Error(`${spec.dir}/Dockerfile has no FROM line`);
  }
  const [first, ...rest] = from.split("/");
  if (rest.length > 0 && (first?.includes(".") || first?.includes(":") || first === "localhost")) {
    return from;
  }
  return rest.length === 0 ? `docker.io/library/${from}` : `docker.io/${from}`;
}

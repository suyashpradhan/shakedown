import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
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
  /**
   * The image this one builds on (ADR 0075). It's built first, and its tag is
   * passed as the `SHAKEDOWN_BASE` build argument, so the Dockerfile says
   * `FROM ${SHAKEDOWN_BASE}`. The base's tag is part of this one's.
   */
  base?: ImageSpec;
  /** The Dockerfile, relative to `dir`. Default: `Dockerfile`. */
  dockerfile?: string;
}

/**
 * Label on the base sandbox image, holding its own tag. Images built on it
 * inherit the label, so a custom image can be checked to be built `FROM` the
 * current base (ADR 0075).
 */
export const SANDBOX_BASE_LABEL = `${DOCKER_LABEL_PREFIX}.sandbox-base`;
/** The build argument a profile's Dockerfile builds `FROM`. */
export const BASE_BUILD_ARG = "SHAKEDOWN_BASE";

const imagesDir = fileURLToPath(new URL("../images/", import.meta.url));

export const PROXY_IMAGE: ImageSpec = {
  name: "shakedown-proxy",
  dir: join(imagesDir, "proxy"),
  files: ["Dockerfile", ".dockerignore", "shakedown_proxy.py"],
};

/** The base sandbox, and the `node` profile (ADR 0019, ADR 0075). */
export const SANDBOX_IMAGE: ImageSpec = {
  name: "shakedown-sandbox",
  dir: join(imagesDir, "sandbox"),
  files: ["Dockerfile", "env-proxy.cjs", "local-forward.cjs"],
};

/** The `python` profile: the base plus Python 3, pip and uv. */
export const PYTHON_SANDBOX_IMAGE: ImageSpec = {
  name: "shakedown-sandbox-python",
  dir: join(imagesDir, "sandbox-python"),
  files: ["Dockerfile"],
  base: SANDBOX_IMAGE,
};

/** The `go` profile: the base plus Go. */
export const GO_SANDBOX_IMAGE: ImageSpec = {
  name: "shakedown-sandbox-go",
  dir: join(imagesDir, "sandbox-go"),
  files: ["Dockerfile"],
  base: SANDBOX_IMAGE,
};

/** Files a custom image's build context may hold before it stops being sensible to hash. */
const MAX_CONTEXT_FILES = 2000;
const SKIPPED_DIRS = new Set([".git", "node_modules", ".shakedown"]);

/**
 * The `custom` profile: a Dockerfile in the user's repository, built with its
 * folder as the context and `FROM ${SHAKEDOWN_BASE}`. Every file in that
 * folder decides the tag, so editing one rebuilds the image.
 *
 * @throws ShakedownError `INVALID_CONFIG` if the folder is too big to be a build context
 */
export function customSandboxImage(dockerfilePath: string): ImageSpec {
  const dir = join(dockerfilePath, "..");
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) walk(path);
      } else if (entry.isFile() || statSync(path).isFile()) {
        files.push(relative(dir, path));
      }
      if (files.length > MAX_CONTEXT_FILES) {
        throw new ShakedownError(
          "INVALID_CONFIG",
          `sandbox.dockerfile's folder ${dir} holds more than ${MAX_CONTEXT_FILES} files, and it's the build context`,
          { hint: "Put the Dockerfile in a folder of its own, e.g. sandbox/Dockerfile." },
        );
      }
    }
  };
  walk(dir);
  return {
    name: "shakedown-sandbox-custom",
    dir,
    files,
    base: SANDBOX_IMAGE,
    dockerfile: relative(dir, dockerfilePath),
  };
}

/**
 * `name:<hash of the build files>`. Changing the Dockerfile or the addon
 * changes the tag, so a stale image is never mistaken for the current one,
 * and an unchanged image is never rebuilt.
 */
export function imageRef(spec: ImageSpec): string {
  const hash = createHash("sha256");
  if (spec.base !== undefined) hash.update(`base ${imageRef(spec.base)}\0`);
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
  const base = spec.base === undefined ? undefined : await ensureImage(spec.base, options);
  const ref = imageRef(spec);
  if (await imageExists(ref, options)) {
    if (base !== undefined) await checkBuiltOnBase(spec, ref, base.ref, options);
    return { ref, built: false };
  }
  const podman = (await dockerVersion(options)).server.product?.startsWith("Podman") === true;
  const args = ["build", "--tag", ref, "--label", `${DOCKER_LABEL_PREFIX}.image=${spec.name}`];
  // The base names itself; images built on it inherit the label.
  if (base === undefined) args.push("--label", `${SANDBOX_BASE_LABEL}=${ref}`);
  else args.push("--build-arg", `${BASE_BUILD_ARG}=${base.ref}`);
  if (spec.dockerfile !== undefined) args.push("--file", join(spec.dir, spec.dockerfile));
  const result = await runDocker([...args, spec.dir], {
    timeoutMs: 10 * 60_000,
    ...options,
    // Podman builds with its own builder behind the classic build API.
    // Through BuildKit, the CLI would start a separate builder container,
    // which keeps a second copy of every layer (ADR 0072).
    ...(podman ? { env: { ...(options.env ?? process.env), DOCKER_BUILDKIT: "0" } } : {}),
  });
  if (result.exitCode !== 0) {
    const tail = result.stderr.trim().split("\n").slice(-5).join("\n");
    throw new ShakedownError("IMAGE_BUILD_FAILED", `building ${ref} failed:\n${tail}`, {
      hint:
        podman && REFUSED_LOGIN.test(result.stderr)
          ? `Docker Hub refused the login the docker CLI passed to Podman (often Docker Desktop's). Pull the base image with Podman's own login, then retry: podman pull ${baseImage(spec)}`
          : "Check your network connection (the base image is downloaded from Docker Hub) and retry.",
    });
  }
  if (base !== undefined) await checkBuiltOnBase(spec, ref, base.ref, options);
  return { ref, built: true };
}

/**
 * Refuses an image that isn't built on the current base (ADR 0075). The base
 * holds the proxy settings and the CA trust, and labels itself with its tag;
 * an image `FROM` it inherits the label. A custom Dockerfile that starts
 * from anything else would run without those, so it's never used.
 *
 * @throws ShakedownError `INVALID_CONFIG`
 */
async function checkBuiltOnBase(
  spec: ImageSpec,
  ref: string,
  baseRef: string,
  options: DockerCliOptions,
): Promise<void> {
  const result = await runDocker(
    ["image", "inspect", "--format", `{{index .Config.Labels "${SANDBOX_BASE_LABEL}"}}`, ref],
    options,
  );
  const label = result.stdout.trim();
  if (result.exitCode === 0 && label === baseRef) return;
  throw new ShakedownError(
    "INVALID_CONFIG",
    `${spec.dockerfile ?? "Dockerfile"} in ${spec.dir} isn't built on Shakedown's sandbox image (${label === "" || label === "<no value>" ? "no base label" : `built on ${label}, not ${baseRef}`})`,
    {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile line, not a template
      hint: "Start the Dockerfile with these two lines, so the run keeps the proxy settings and CA trust: ARG SHAKEDOWN_BASE, then FROM ${SHAKEDOWN_BASE}.",
    },
  );
}

/** How a registry says it refused the credentials it was sent. */
const REFUSED_LOGIN = /incorrect username or password|unauthorized/i;

/**
 * The image the Dockerfile builds `FROM`, written out in full
 * (`docker.io/library/node:…`), so `podman pull` needs no short-name lookup.
 */
export function baseImage(spec: ImageSpec): string {
  const dockerfile = readFileSync(join(spec.dir, "Dockerfile"), "utf8");
  // A FROM naming a build argument is our own base, not something to pull.
  const from = /^FROM\s+([^$\s]\S*)/m.exec(dockerfile)?.[1];
  if (from === undefined) {
    throw new Error(`${spec.dir}/Dockerfile has no FROM line`);
  }
  const [first, ...rest] = from.split("/");
  if (rest.length > 0 && (first?.includes(".") || first?.includes(":") || first === "localhost")) {
    return from;
  }
  return rest.length === 0 ? `docker.io/library/${from}` : `docker.io/${from}`;
}

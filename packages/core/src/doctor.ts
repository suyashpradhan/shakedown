import { dirname, isAbsolute, relative } from "node:path";
import {
  type DockerVersion,
  dockerVersion,
  type HostProbe,
  type HostTarget,
  type ImageSpec,
  imageExists,
  imageRef,
  OPENCODE_VERSION,
  PROXY_IMAGE,
  probeHosts,
  SANDBOX_IMAGE,
} from "@shakedownhq/runner";
import {
  type ErrorCategory,
  READ_ONLY_METHODS,
  type SecretMethods,
  ShakedownError,
} from "@shakedownhq/schemas";
import { type LoadedConfig, loadConfig } from "./config.js";
import { helperModelOf, isLoopback, resolveModel } from "./model-providers.js";
import { hostTargets, reachabilityChecks, tasksIfAny } from "./reachability.js";
import { inspectSecrets, liveKeyHint, missingSecretHint, readEnvFile } from "./secrets.js";

/** The lowest Node version Shakedown supports (`engines` in package.json, ADR 0015). */
export const MIN_NODE_VERSION = "22.18.0";

/** `warn`: worth knowing, but doesn't stop a run and doesn't change the exit code. */
export type DoctorStatus = "pass" | "warn" | "fail" | "skip";

/** One line of `shakedown doctor`. */
export interface DoctorCheck {
  status: DoctorStatus;
  /** What was checked and what was found, e.g. `Node.js 22.23.1`. */
  summary: string;
  /** What to do about a failure. */
  hint?: string;
  /** Who has to act on a failure; decides the exit code. */
  category?: ErrorCategory;
}

export interface DoctorOptions {
  cwd?: string;
  configPath?: string;
  /** The real environment. Default: `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Default: the running Node's version. */
  nodeVersion?: string;
  /** Default: asks the docker CLI. Tests pass a stand-in. */
  probeDocker?: () => Promise<DockerVersion>;
  /** Default: `docker image inspect`. Tests pass a stand-in. */
  probeImage?: (ref: string) => Promise<boolean>;
  /** Default: a container from the proxy image (ADR 0071). Tests pass a stand-in. */
  probeHosts?: (targets: readonly HostTarget[]) => Promise<HostProbe[]>;
}

/**
 * Checks that this machine and project can run Shakedown: Node, Docker, the
 * images, the config file, every key the config needs, and whether Docker
 * reaches the hosts a run needs. Expected problems become
 * failed checks rather than errors, so one run reports all of them. Key
 * values are never part of the report, only their names and where they came from.
 */
export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorCheck[]> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const checks: DoctorCheck[] = [checkNode(options.nodeVersion ?? process.versions.node)];
  const docker = await checkDocker(options.probeDocker ?? (() => dockerVersion()));
  checks.push(docker);
  // The reachability probe runs in a proxy container, so it needs both.
  let proxyReady = false;
  if (docker.status === "pass") {
    const probe = options.probeImage ?? ((ref) => imageExists(ref));
    for (const image of IMAGES) {
      const check = await checkImage(image, probe);
      if (image.spec === PROXY_IMAGE) proxyReady = check.status === "pass";
      checks.push(check);
    }
  } else {
    checks.push({ status: "skip", summary: "Images: checked once Docker is reachable" });
  }

  let loaded: LoadedConfig;
  try {
    loaded = await loadConfig({ cwd, configPath: options.configPath });
  } catch (error) {
    checks.push(failure(error));
    checks.push({ status: "skip", summary: "Keys and hosts: checked once the config loads" });
    return checks;
  }
  checks.push({
    status: "pass",
    summary: `Config ${displayPath(cwd, loaded.path)}: ${describe(loaded)}`,
  });
  checks.push(...checkModels(loaded));
  checks.push(...checkSecrets(loaded, env));
  checks.push(...(await checkHosts(loaded, proxyReady, docker.status === "pass", options)));
  return checks;
}

/** Whether Docker reaches each host a run needs (ADR 0071), or why that wasn't checked. */
async function checkHosts(
  loaded: LoadedConfig,
  proxyReady: boolean,
  dockerReady: boolean,
  options: DoctorOptions,
): Promise<DoctorCheck[]> {
  if (!dockerReady) return [{ status: "skip", summary: "Hosts: checked once Docker is reachable" }];
  if (!proxyReady) {
    return [{ status: "skip", summary: "Hosts: checked once the proxy image is built" }];
  }
  const targets = hostTargets(loaded, tasksIfAny(loaded));
  try {
    return reachabilityChecks(await (options.probeHosts ?? ((t) => probeHosts(t)))(targets));
  } catch (error) {
    if (!(error instanceof ShakedownError)) throw error;
    return [{ status: "warn", summary: `Hosts: not checked: ${error.message}`, hint: error.hint }];
  }
}

function checkNode(version: string): DoctorCheck {
  if (compareVersions(version, MIN_NODE_VERSION) >= 0) {
    return { status: "pass", summary: `Node.js ${version}` };
  }
  return {
    status: "fail",
    summary: `Node.js ${version} is older than ${MIN_NODE_VERSION}`,
    hint: `Install Node ${MIN_NODE_VERSION} or newer (22.x or 24.x LTS).`,
    category: "environment",
  };
}

async function checkDocker(probe: () => Promise<DockerVersion>): Promise<DoctorCheck> {
  let version: DockerVersion;
  try {
    version = await probe();
  } catch (error) {
    return failure(error);
  }
  const { client, server } = version;
  const context = client.context === undefined ? "" : `, context ${client.context}`;
  const product = server.product === undefined ? "" : ` (${server.product})`;
  const summary = `Docker ${client.version}${context}, engine ${server.version} ${server.os}/${server.arch}${product}`;
  if (server.os !== "linux") {
    return {
      status: "fail",
      summary: `${summary}: Shakedown needs Linux containers`,
      hint: "Switch Docker to Linux containers.",
      category: "environment",
    };
  }
  return { status: "pass", summary };
}

/** The images a run needs, and what to tell people about building them. */
const IMAGES: ReadonlyArray<{ spec: ImageSpec; label: string; detail?: string; build: string }> = [
  {
    spec: PROXY_IMAGE,
    label: "Proxy image",
    build: "about a minute the first time: the mitmproxy base image is ~380 MB",
  },
  {
    spec: SANDBOX_IMAGE,
    label: "Sandbox image",
    detail: `OpenCode ${OPENCODE_VERSION}`,
    build: "a few minutes the first time: Node, git and OpenCode come to ~780 MB",
  },
];

async function checkImage(
  { spec, label, detail, build }: (typeof IMAGES)[number],
  probe: (ref: string) => Promise<boolean>,
): Promise<DoctorCheck> {
  const ref = imageRef(spec);
  const suffix = detail === undefined ? "" : ` (${detail})`;
  if (await probe(ref)) {
    return { status: "pass", summary: `${label} ${ref}${suffix}` };
  }
  return {
    status: "warn",
    summary: `${label} ${ref}${suffix} is not built yet`,
    hint: `It's built before the first run (${build}).`,
  };
}

/**
 * Warnings about the models, none when all is well (ADR 0070): a free model
 * has no spend limit, and an agent model on this machine needs a port the
 * sandbox can tunnel (ADR 0071).
 */
export function checkModels(loaded: LoadedConfig): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const helper = helperModelOf(loaded.config).model;
  const all = [
    ...loaded.config.models.map((m) => ({ m, agent: true })),
    { m: helper, agent: false },
  ];
  const seen = new Set<string>();
  for (const { m, agent } of all) {
    const resolved = resolveModel(m);
    if (agent && isLoopback(resolved.host) && resolved.port < 1024) {
      checks.push({
        status: "warn",
        summary: `Model ${m.id} is at ${resolved.baseURL}, on this machine at port ${resolved.port}: the sandbox reaches this machine only on a port of 1024 or above`,
        hint: "Point baseURL at the server's own port, e.g. http://localhost:11434/v1 for Ollama.",
      });
    }
    if (resolved.price === "free" && !seen.has(m.id)) {
      seen.add(m.id);
      checks.push({
        status: "warn",
        summary: `Model ${m.id} is free, so no spend limit applies to it: only each task's maxSteps bounds a run`,
      });
    }
  }
  return checks;
}

function checkSecrets(
  loaded: LoadedConfig,
  env: Readonly<Record<string, string | undefined>>,
): DoctorCheck[] {
  const envFile = readEnvFile(dirname(loaded.path));
  return inspectSecrets(loaded.config, env, envFile).map((status): DoctorCheck => {
    const hosts = status.hosts.join(", ");
    if (status.state === "ok") {
      const access = accessNote(status.methods);
      return {
        status: "pass",
        summary: `${status.name} is set (from ${status.source}), scoped to ${hosts}${access}`,
      };
    }
    if (status.state === "missing") {
      return {
        status: "fail",
        summary: `${status.name} is not set`,
        hint: missingSecretHint([status.name], dirname(loaded.path)),
        category: "environment",
      };
    }
    return {
      status: "fail",
      summary: `${status.name} holds a live ${status.service} key (from ${status.source})`,
      hint: liveKeyHint(status.use),
      category: "environment",
    };
  });
}

/** How a key's hosts are limited (ADR 0069), for its doctor line: nothing when they aren't. */
export function accessNote(methods: SecretMethods): string {
  if (methods === "any") return "";
  const list = methods.join(", ");
  const readOnly = methods.every((m) => (READ_ONLY_METHODS as readonly string[]).includes(m));
  return readOnly ? `, read-only (${list})` : `, limited to ${list}`;
}

/** Turns an expected error into a failed check; anything else is a bug and propagates. */
function failure(error: unknown): DoctorCheck {
  if (!(error instanceof ShakedownError)) {
    throw error;
  }
  return {
    status: "fail",
    summary: error.message,
    hint: error.hint,
    category: error.category,
  };
}

function describe({ config }: LoadedConfig): string {
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return [
    count(config.models.length, "model"),
    count(config.agents.length, "agent"),
    count(config.repeats, "repeat"),
  ].join(", ");
}

/** Relative to cwd when the file is inside it, absolute otherwise (no `../../..`). */
function displayPath(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  return rel.startsWith("..") || isAbsolute(rel) ? path : rel;
}

/** Compares dotted numeric versions like `22.18.0`. Negative, zero or positive. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

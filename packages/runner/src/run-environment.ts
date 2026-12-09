import { hostname } from "node:os";
import { posix } from "node:path";
import { PathSafeIdSchema, parseOrThrow, ShakedownError } from "@shakedownhq/schemas";
import { type DockerCliOptions, type DockerResult, runDocker } from "./docker.js";
import { ensureImage, type ImageSpec, PROXY_IMAGE, SANDBOX_IMAGE } from "./images.js";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import {
  PROXY_CA_CERT_PATH,
  PROXY_CONFIG_PATH,
  PROXY_HOSTNAME,
  PROXY_READY_LINE,
  PROXY_RECORDS_PATH,
  type ProxyConfig,
  type ProxyConfigInput,
  ProxyConfigSchema,
} from "./proxy.js";
import { SANDBOX_CA_CERT_PATH, SANDBOX_USER, SANDBOX_WORKDIR } from "./sandbox.js";
import { createTar, type TarEntry, tarEntriesFromDirectory } from "./tar.js";

// Labels on every resource a run creates. `run` finds a run's resources;
// `host` and `pid` say which Shakedown process owns them, so a sweep can tell
// a crashed run's leftovers from another run that is still going (ADR 0020).
export const RUN_LABEL = `${DOCKER_LABEL_PREFIX}.run`;
export const ROLE_LABEL = `${DOCKER_LABEL_PREFIX}.role`;
export const HOST_LABEL = `${DOCKER_LABEL_PREFIX}.host`;
export const PID_LABEL = `${DOCKER_LABEL_PREFIX}.pid`;

export interface ResourceLimits {
  /** Hard memory cap for the sandbox. */
  memoryMb: number;
  cpus: number;
  /** Maximum processes in the sandbox; stops fork bombs. */
  pids: number;
}

export const DEFAULT_LIMITS: ResourceLimits = { memoryMb: 4096, cpus: 2, pids: 1024 };

export interface RunEnvironmentSpec {
  runId: string;
  /** What the proxy allows, and the real keys it swaps in. Only the proxy ever sees `value`s. */
  proxy: ProxyConfigInput;
  /** The sandbox's environment. Placeholders only: a real key here is refused. */
  env?: Readonly<Record<string, string>>;
  /** A host folder whose contents become the sandbox's workspace, owned by the agent's user. */
  workspace?: string;
  /**
   * Files added at the top of the workspace, replacing a workspace file of the
   * same name. Experiments put a fix's `AGENTS.md` here (ADR 0042).
   */
  files?: readonly WorkspaceFile[];
  limits?: Partial<ResourceLimits>;
  /** How long the proxy may take to become ready. Default: 30 seconds. */
  readyTimeoutMs?: number;
  /** Extra labels on every resource, e.g. to find a test's resources. */
  labels?: Readonly<Record<string, string>>;
  /** The sandbox image: a toolchain profile (ADR 0075). Default: the base, `node`. */
  sandboxImage?: ImageSpec;
  docker?: DockerCliOptions;
}

/** A file for the top of the workspace: a plain name like `AGENTS.md`, no folders. */
export interface WorkspaceFile {
  name: string;
  content: string;
}

/**
 * What goes into the sandbox's workspace: the folder's contents, then
 * `files`, each replacing an entry of the same name. Everything is owned by `owner`.
 *
 * @throws ShakedownError `INTERNAL` for a file name with a folder or `..` in it;
 *   `INVALID_TASK` for a folder with something other than files and folders
 */
export function workspaceEntries(
  dir: string | undefined,
  files: readonly WorkspaceFile[],
  owner: { uid: number; gid: number },
): TarEntry[] {
  const added = new Set<string>();
  for (const file of files) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(file.name) || file.name.includes("..")) {
      throw new ShakedownError("INTERNAL", `not a plain file name for the workspace: ${file.name}`);
    }
    added.add(file.name);
  }
  const fromDir = dir === undefined ? [] : tarEntriesFromDirectory(dir, owner);
  return [
    ...fromDir.filter((entry) => !added.has(entry.path)),
    ...files.map(
      (file): TarEntry => ({
        path: file.name,
        type: "file",
        mode: 0o644,
        content: file.content,
        ...owner,
      }),
    ),
  ];
}

export interface ExecOptions {
  /** Stopped (SIGTERM, then SIGKILL 5 seconds later) after this long. */
  timeoutMs: number;
  env?: Readonly<Record<string, string>>;
  /** Default: the workspace. */
  cwd?: string;
  /** Written to the command's stdin. Without it, stdin is empty. */
  input?: string;
  /** Called with stdout as it arrives. */
  onStdout?: (chunk: string) => void;
  /**
   * Stops the command early, as its time limit would: SIGTERM to the command
   * and everything it started, then SIGKILL 5 seconds later.
   */
  signal?: AbortSignal;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** `signal` stopped it. */
  stopped?: boolean;
}

/** Environments not yet closed, so a signal handler can remove them. */
const active = new Set<RunEnvironment>();

/**
 * Everything one run needs, in Docker:
 *
 *     sandbox ──(internal network)── proxy ──(egress network)── internet
 *
 * The sandbox is only on an `--internal` network, which has no route out, so
 * the proxy is its only way to reach anything. The proxy also joins a per-run
 * egress network that nothing else is on. Both containers run with every
 * capability dropped. Always `close()` it: `withRunEnvironment` does.
 */
export class RunEnvironment {
  readonly runId: string;
  /** Container and network names, all derived from the run id. */
  readonly names: { proxy: string; sandbox: string; internal: string; egress: string };
  /** The image tags used, for the run's metadata. */
  readonly images: { proxy: string; sandbox: string };
  readonly #docker: DockerCliOptions;
  #closing: Promise<void> | undefined;

  private constructor(
    runId: string,
    images: { proxy: string; sandbox: string },
    docker: DockerCliOptions,
  ) {
    this.runId = runId;
    const base = `shakedown-${runId}`;
    this.names = {
      proxy: `${base}-proxy`,
      sandbox: `${base}-sandbox`,
      internal: `${base}-internal`,
      egress: `${base}-egress`,
    };
    this.images = images;
    this.#docker = docker;
  }

  /**
   * Creates the networks, starts the proxy and waits until it's ready, then
   * starts the sandbox with the proxy's CA and the workspace copied in. If
   * any step fails, whatever was created is removed before the error is thrown.
   *
   * @throws ShakedownError `SANDBOX_FAILED`, `IMAGE_BUILD_FAILED`, `DOCKER_UNAVAILABLE`,
   *   `INVALID_TASK` (bad workspace), or `INTERNAL` (a real key in `env`)
   */
  static async start(spec: RunEnvironmentSpec): Promise<RunEnvironment> {
    // Everything that can be checked without Docker is checked first.
    const runId = parseOrThrow(PathSafeIdSchema, spec.runId, {
      code: "INTERNAL",
      source: "run id",
    });
    const proxyConfig = parseOrThrow(ProxyConfigSchema, spec.proxy, {
      code: "INTERNAL",
      source: "proxy config",
    });
    const env = spec.env ?? {};
    refuseRealKeys(env, proxyConfig);
    const limits = { ...DEFAULT_LIMITS, ...spec.limits };
    const workspace = workspaceEntries(spec.workspace, spec.files ?? [], SANDBOX_USER);
    const docker = spec.docker ?? {};

    const [proxyImage, sandboxImage] = await Promise.all([
      ensureImage(PROXY_IMAGE, docker),
      ensureImage(spec.sandboxImage ?? SANDBOX_IMAGE, docker),
    ]);
    const run = new RunEnvironment(
      runId,
      { proxy: proxyImage.ref, sandbox: sandboxImage.ref },
      docker,
    );
    active.add(run);
    try {
      await run.#create(proxyConfig, env, limits, workspace, spec);
    } catch (error) {
      // Clean up what was created; the start error is the one worth reporting.
      await run.close().catch(() => {});
      throw error;
    }
    return run;
  }

  async #create(
    proxyConfig: ProxyConfig,
    env: Readonly<Record<string, string>>,
    limits: ResourceLimits,
    workspace: readonly TarEntry[],
    spec: RunEnvironmentSpec,
  ): Promise<void> {
    const { proxy, sandbox, internal, egress } = this.names;
    const labels = (role: string) =>
      Object.entries({
        [RUN_LABEL]: this.runId,
        [ROLE_LABEL]: role,
        [HOST_LABEL]: hostname(),
        [PID_LABEL]: String(process.pid),
        ...spec.labels,
      }).flatMap(([key, value]) => ["--label", `${key}=${value}`]);
    const hardened = ["--cap-drop", "ALL", "--security-opt", "no-new-privileges"];

    // Ports on the user's machine the sandbox reaches as localhost (ADR 0071).
    const hostPorts = localPorts(proxyConfig);

    await this.#must(["network", "create", "--internal", ...labels("network"), internal]);
    await this.#must(["network", "create", ...labels("network"), egress]);

    // The proxy: on the internal network as `shakedown-proxy`, plus the egress network.
    await this.#must([
      "create",
      "--name",
      proxy,
      ...labels("proxy"),
      ...hardened,
      "--network",
      internal,
      "--network-alias",
      PROXY_HOSTNAME,
      // Names the user's machine on any engine; Docker Desktop and OrbStack
      // name it already. The proxy only, never the sandbox, and only when the
      // run allows a port there.
      ...(hostPorts.length > 0 ? ["--add-host", `${HOST_MACHINE}:host-gateway`] : []),
      "--memory",
      "1g",
      "--pids-limit",
      "256",
      this.images.proxy,
    ]);
    await this.#must(["network", "connect", egress, proxy]);
    // The config holds real keys: it goes from memory to the container via stdin.
    const config = createTar([
      {
        path: posix.basename(PROXY_CONFIG_PATH),
        type: "file",
        mode: 0o644,
        content: JSON.stringify(proxyConfig),
      },
    ]);
    await this.#must(["cp", "-", `${proxy}:${posix.dirname(PROXY_CONFIG_PATH)}`], {
      input: config,
    });
    await this.#must(["start", proxy]);
    await this.#waitForProxy(proxyConfig, spec.readyTimeoutMs ?? 30_000);

    // The sandbox: internal network only, never root, sleeping until told what to run.
    await this.#must([
      "create",
      "--name",
      sandbox,
      ...labels("sandbox"),
      ...hardened,
      "--init",
      "--network",
      internal,
      "--memory",
      `${limits.memoryMb}m`,
      "--cpus",
      String(limits.cpus),
      "--pids-limit",
      String(limits.pids),
      ...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
      this.images.sandbox,
      "sleep",
      "infinity",
    ]);
    // The CA certificate (not its key) is the only CA the sandbox will trust.
    const ca = await this.#must(["exec", proxy, "cat", PROXY_CA_CERT_PATH]);
    await this.#must(["cp", "-", `${sandbox}:${posix.dirname(SANDBOX_CA_CERT_PATH)}`], {
      input: createTar([
        {
          path: posix.basename(SANDBOX_CA_CERT_PATH),
          type: "file",
          mode: 0o644,
          content: ca.stdout,
        },
      ]),
    });
    if (workspace.length > 0) {
      // --archive keeps the owner from the archive (the agent's user); without it, root.
      await this.#must(["cp", "--archive", "-", `${sandbox}:${SANDBOX_WORKDIR}`], {
        input: createTar(workspace),
      });
    }
    await this.#must(["start", sandbox]);
    if (hostPorts.length > 0) await this.#startLocalForward(hostPorts);
  }

  /** The sandbox's tunnels for localhost:<port>, as the agent's user, ready before the agent starts. */
  async #startLocalForward(ports: readonly number[]): Promise<void> {
    const { sandbox } = this.names;
    await this.#must([
      "exec",
      "--detach",
      sandbox,
      "sh",
      "-c",
      `NODE_OPTIONS= exec node ${LOCAL_FORWARD_SCRIPT} ${ports.join(" ")} >${LOCAL_FORWARD_LOG} 2>&1`,
    ]);
    const deadline = Date.now() + 10_000;
    for (;;) {
      const log = await this.#run(["exec", sandbox, "cat", LOCAL_FORWARD_LOG]);
      if (log.stdout.includes("ready")) return;
      if (log.stdout.includes("local-forward:") || Date.now() > deadline) {
        throw new ShakedownError(
          "SANDBOX_FAILED",
          `the sandbox couldn't listen on localhost for ${ports.join(", ")}: ${log.stdout.trim() || "no answer"}`,
          { hint: "Ports below 1024 can't be used; pick the local server's own port." },
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async #waitForProxy(config: ProxyConfig, timeoutMs: number): Promise<void> {
    const { proxy } = this.names;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const logs = await this.#run(["logs", proxy]);
      if (logs.stdout.includes(PROXY_READY_LINE)) return;
      const state = await this.#run(["inspect", "--format", "{{.State.Running}}", proxy]);
      const exited = state.stdout.trim() === "false";
      if (exited || Date.now() > deadline) {
        // The proxy never logs key values, but a traceback quoting the config
        // could. Scrub before the text goes anywhere.
        const tail = redact(`${logs.stdout}${logs.stderr}`, config).trim().split("\n").slice(-5);
        throw new ShakedownError(
          "SANDBOX_FAILED",
          exited
            ? `the proxy exited during start-up:\n${tail.join("\n")}`
            : `the proxy wasn't ready within ${timeoutMs / 1000}s`,
          {
            hint: "Run `shakedown doctor`, then retry. If it keeps failing, report the output above.",
          },
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /**
   * Runs a command in the sandbox as the agent's user. A non-zero exit is a
   * result, not an error. Output is buffered (up to 16 MB).
   *
   * @throws ShakedownError `SANDBOX_FAILED` if the sandbox is gone
   */
  async exec(command: readonly string[], options: ExecOptions): Promise<ExecResult> {
    const seconds = Math.max(1, Math.ceil(options.timeoutMs / 1000));
    const started = Date.now();
    let stopped = false;
    const stop = () => {
      stopped = true;
      void this.#stopCommands();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    if (options.signal?.aborted) stop();
    let result: DockerResult;
    try {
      result = await this.#exec(command, options, seconds);
    } finally {
      options.signal?.removeEventListener("abort", stop);
    }
    if (result.exitCode !== 0 && /^Error response from daemon:/m.test(result.stderr)) {
      throw new ShakedownError(
        "SANDBOX_FAILED",
        `the sandbox is gone: ${firstLine(result.stderr)}`,
        {
          hint: "Docker removed or stopped the container. Run shakedown doctor to check Docker and the images, then try again.",
        },
      );
    }
    // 124: timeout stopped it. 137: it ignored SIGTERM and was killed.
    const timedOut =
      !stopped &&
      (result.exitCode === 124 ||
        (result.exitCode === 137 && Date.now() - started >= seconds * 1000));
    return { ...result, timedOut, ...(stopped ? { stopped } : {}) };
  }

  /**
   * Sends SIGTERM to the `timeout` wrapping each running command. It passes
   * the signal to the command's whole process group and sends SIGKILL after
   * `--kill-after`, just as when its time is up. The container's own
   * processes (docker-init and its `sleep infinity`) aren't touched, so the
   * sandbox stays up for checks. The image has no pkill, hence /proc.
   * Failures are ignored: the command's time limit still applies.
   */
  async #stopCommands(): Promise<void> {
    const script =
      'for p in /proc/[0-9]*; do [ "$(cat "$p/comm" 2>/dev/null)" = timeout ] && kill -TERM "$(basename "$p")" 2>/dev/null; done; true';
    await this.#run(["exec", this.names.sandbox, "sh", "-c", script], {
      timeoutMs: 15_000,
    }).catch(() => {});
  }

  #exec(command: readonly string[], options: ExecOptions, seconds: number): Promise<DockerResult> {
    return this.#run(
      [
        "exec",
        ...(options.input === undefined ? [] : ["--interactive"]),
        "--workdir",
        options.cwd ?? SANDBOX_WORKDIR,
        ...Object.entries(options.env ?? {}).flatMap(([key, value]) => [
          "--env",
          `${key}=${value}`,
        ]),
        this.names.sandbox,
        // coreutils timeout, inside the container: stopping the docker CLI on
        // the host wouldn't stop the process in the sandbox.
        "timeout",
        "--kill-after=5s",
        `${seconds}s`,
        ...command,
      ],
      {
        // A backstop in case the engine itself hangs.
        timeoutMs: seconds * 1000 + 15_000,
        ...(options.input === undefined ? {} : { input: Buffer.from(options.input, "utf8") }),
        ...(options.onStdout === undefined ? {} : { onStdout: options.onStdout }),
      },
    );
  }

  /** Copies the proxy's recording (`http.jsonl`) to a host path. It holds no real keys. */
  async copyRecords(destination: string): Promise<void> {
    await this.#must(["cp", `${this.names.proxy}:${PROXY_RECORDS_PATH}`, destination]);
  }

  /**
   * Removes the containers and networks. Safe to call more than once and
   * concurrently; something already gone counts as removed.
   *
   * @throws ShakedownError `CLEANUP_FAILED`, naming what's left
   */
  close(): Promise<void> {
    this.#closing ??= this.#remove();
    return this.#closing;
  }

  async #remove(): Promise<void> {
    const { proxy, sandbox, internal, egress } = this.names;
    const left: string[] = [];
    try {
      const containers = await this.#run(["rm", "--force", "--volumes", sandbox, proxy]);
      left.push(...unremoved(containers, [sandbox, proxy], /No such container/));
      const networks = await this.#run(["network", "rm", internal, egress]);
      left.push(...unremoved(networks, [internal, egress], /not found/));
    } finally {
      active.delete(this);
    }
    if (left.length > 0) {
      throw new ShakedownError("CLEANUP_FAILED", `could not remove ${left.join(", ")}`, {
        hint: "The next run removes leftovers automatically, or remove them with `docker rm -f` / `docker network rm`.",
      });
    }
  }

  #run(
    args: string[],
    options: { input?: Buffer; timeoutMs?: number } = {},
  ): Promise<DockerResult> {
    return runDocker(args, { ...this.#docker, ...options });
  }

  /** Like #run, but a non-zero exit is a failure. */
  async #must(args: string[], options: { input?: Buffer } = {}): Promise<DockerResult> {
    const result = await this.#run(args, options);
    if (result.exitCode !== 0) {
      throw new ShakedownError(
        "SANDBOX_FAILED",
        `\`docker ${args[0]} ${args[1] ?? ""}\` failed: ${firstLine(result.stderr) ?? `exit ${result.exitCode}`}`,
        { hint: "Run `shakedown doctor` to check Docker, then retry." },
      );
    }
    return result;
  }
}

/**
 * Starts a run environment, passes it to `use`, and always closes it, whether
 * `use` returns or throws.
 */
export async function withRunEnvironment<T>(
  spec: RunEnvironmentSpec,
  use: (run: RunEnvironment) => Promise<T>,
): Promise<T> {
  const run = await RunEnvironment.start(spec);
  try {
    return await use(run);
  } finally {
    await run.close();
  }
}

/** Closes every environment not yet closed. Used on Ctrl+C and SIGTERM. */
export async function closeAllRunEnvironments(): Promise<void> {
  await Promise.allSettled([...active].map((run) => run.close()));
}

/** How many environments are open, for tests and diagnostics. */
export function openRunEnvironments(): number {
  return active.size;
}

/**
 * The sandbox must only ever hold placeholders. This catches a caller bug
 * that would hand the agent a real key, before anything is created.
 */
function refuseRealKeys(env: Readonly<Record<string, string>>, config: ProxyConfig): void {
  for (const secret of config.secrets) {
    for (const [key, value] of Object.entries(env)) {
      if (value.includes(secret.value) || key.includes(secret.value)) {
        throw new ShakedownError(
          "INTERNAL",
          `refusing to start: the sandbox's ${key} would contain the real value of ${secret.name}`,
        );
      }
    }
  }
}

function redact(text: string, config: ProxyConfig): string {
  let out = text;
  for (const secret of config.secrets)
    out = out.replaceAll(secret.value, `[secret ${secret.name}]`);
  return out;
}

/** Names a multi-target `docker rm` failed on, ignoring those that were already gone. */
function unremoved(result: DockerResult, names: readonly string[], gone: RegExp): string[] {
  if (result.exitCode === 0) return [];
  const errors = result.stderr.split("\n").filter((line) => line.trim() !== "" && !gone.test(line));
  const named = names.filter((name) => errors.some((line) => line.includes(name)));
  // An error that names nothing (the engine went away, say) may have left any of them.
  return named.length > 0 || errors.length === 0 ? named : [...names];
}

function firstLine(text: string): string | undefined {
  const line = text.trim().split("\n")[0]?.trim();
  return line === "" ? undefined : line;
}

/** What `localhost` in a run's allowlist reaches: the user's machine (ADR 0071). */
export const HOST_MACHINE = "host.docker.internal";
const LOCAL_FORWARD_SCRIPT = "/opt/shakedown/local-forward.cjs";
const LOCAL_FORWARD_LOG = "/tmp/shakedown-local-forward.log";

/** The ports a proxy config allows on `localhost`, which the sandbox tunnels to the proxy. */
export function localPorts(config: Pick<ProxyConfig, "allow">): number[] {
  const entry = config.allow.find((a) => a.host === "localhost");
  return entry === undefined ? [] : [...(entry.ports ?? [])];
}

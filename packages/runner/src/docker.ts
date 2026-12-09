import { execFile } from "node:child_process";
import { ShakedownError } from "@shakedownhq/schemas";
import { z } from "zod";

/**
 * How to reach Docker. By default Shakedown runs the `docker` CLI found on
 * PATH, with the user's environment, so it talks to the same engine (context,
 * DOCKER_HOST) as their own `docker` commands (ADR 0017).
 */
export interface DockerCliOptions {
  /** The docker executable. Default: `docker` from PATH. */
  binary?: string;
  /** Environment for the CLI. Default: `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Kill the CLI if it hasn't finished by then. Default: 30 seconds. */
  timeoutMs?: number;
}

export interface RunDockerOptions extends DockerCliOptions {
  /**
   * Written to the CLI's stdin, e.g. a tar archive for `docker cp -`. Data
   * passed this way never touches the disk, which matters for real keys.
   */
  input?: Buffer;
  /** Called with stdout as it arrives. The result still holds all of it. */
  onStdout?: (chunk: string) => void;
}

export interface DockerResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * Runs `docker <args>` without a shell, so arguments are never interpreted
 * (no quoting bugs, no injection). Resolves with the exit code even when it's
 * non-zero; callers decide what a failure means.
 *
 * @throws ShakedownError `DOCKER_UNAVAILABLE` if the CLI is missing or times out
 */
export function runDocker(
  args: readonly string[],
  options: RunDockerOptions = {},
): Promise<DockerResult> {
  const binary = options.binary ?? "docker";
  const timeoutMs = options.timeoutMs ?? 30_000;
  return new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      [...args],
      { env: options.env ?? process.env, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ exitCode: 0, stdout, stderr });
          return;
        }
        if (error.code === "ENOENT") {
          reject(
            new ShakedownError("DOCKER_UNAVAILABLE", `the docker CLI was not found (${binary})`, {
              hint: "Install Docker Desktop, Colima or OrbStack, and make sure `docker` is on your PATH.",
              cause: error,
            }),
          );
          return;
        }
        if (error.killed) {
          reject(
            new ShakedownError(
              "DOCKER_UNAVAILABLE",
              `\`docker ${args.join(" ")}\` did not finish within ${timeoutMs / 1000}s`,
              {
                hint: "Docker may still be starting, or hung. Restart it and retry.",
                cause: error,
              },
            ),
          );
          return;
        }
        if (typeof error.code === "number") {
          resolve({ exitCode: error.code, stdout, stderr });
          return;
        }
        reject(error);
      },
    );
    const { onStdout } = options;
    if (onStdout !== undefined) child.stdout?.on("data", (chunk) => onStdout(String(chunk)));
    // Always close stdin, so a command that reads it never waits for more.
    // A CLI that exits early closes its end; that shows up as its exit code,
    // not as an EPIPE error here.
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input);
  });
}

// `docker version --format '{{json .}}'`. Only the fields we use; others are dropped.
const VersionOutputSchema = z.object({
  Client: z.object({ Version: z.string(), Context: z.string().optional() }),
  Server: z
    .object({
      Version: z.string(),
      ApiVersion: z.string(),
      Os: z.string(),
      Arch: z.string(),
      KernelVersion: z.string().optional(),
      Platform: z.object({ Name: z.string() }).nullish(),
      Components: z.array(z.object({ Name: z.string(), Version: z.string() })).nullish(),
    })
    .nullable(),
});

export interface DockerVersion {
  client: { version: string; context: string | undefined };
  server: {
    version: string;
    apiVersion: string;
    os: string;
    arch: string;
    /** The product behind the engine, e.g. `Docker Desktop 4.100.1`, `Podman 6.2.1` (ADR 0072). */
    product?: string;
  };
}

/**
 * Which product runs the engine, from what `docker version` reports (ADR 0072),
 * so a bug report says what was used. Undefined when nothing says.
 */
export function engineProduct(
  server: z.infer<typeof VersionOutputSchema>["Server"] & object,
  context: string | undefined,
): string | undefined {
  const podman = server.Components?.find((c) => /podman/i.test(c.Name));
  if (podman !== undefined) return `Podman ${podman.Version}`;
  if (/orbstack/i.test(server.KernelVersion ?? "")) return "OrbStack";
  if (context !== undefined && /^colima(-|$)/.test(context)) return "Colima";
  if (context === "rancher-desktop") return "Rancher Desktop";
  // "Docker Desktop 4.100.1 (247138)": the build number in brackets adds nothing.
  const platform = server.Platform?.Name.replace(/\s*\(\d+\)$/, "").trim();
  return platform === undefined || platform === "" ? undefined : platform;
}

/** Set in Shakedown's container image (ADR 0076). */
export const IN_CONTAINER_ENV = "SHAKEDOWN_IN_CONTAINER";

/** What to do when the engine can't be reached: in our image, it's almost always the missing socket. */
export function dockerUnavailableHint(env: NodeJS.ProcessEnv = process.env): string {
  return env[IN_CONTAINER_ENV] === "1"
    ? 'Shakedown runs in a container here: give it your Docker engine with -v /var/run/docker.sock:/var/run/docker.sock (see getting started, "Without Node").'
    : "Start Docker and retry. If you have several engines, `docker context ls` shows which one is active.";
}

/**
 * The CLI and engine versions, and which context (engine) the CLI talks to.
 * This is the cheapest call that proves the engine is reachable.
 *
 * @throws ShakedownError `DOCKER_UNAVAILABLE` if the CLI is missing or the engine unreachable
 */
export async function dockerVersion(options: DockerCliOptions = {}): Promise<DockerVersion> {
  const result = await runDocker(["version", "--format", "{{json .}}"], options);
  // When the engine is down, the CLI still prints its own half (Server: null)
  // and exits 1, with the reason on stderr.
  const parsed = VersionOutputSchema.safeParse(safeJson(result.stdout));
  if (!parsed.success) {
    throw new ShakedownError("DOCKER_UNAVAILABLE", `unexpected output from \`docker version\``, {
      hint: firstLine(result.stderr) ?? "Run `docker version` yourself to see what's wrong.",
      cause: parsed.error,
    });
  }
  const { Client: client, Server: server } = parsed.data;
  if (server === null || result.exitCode !== 0) {
    const context = client.Context === undefined ? "" : ` (context ${client.Context})`;
    const reason = firstLine(result.stderr);
    throw new ShakedownError(
      "DOCKER_UNAVAILABLE",
      `cannot reach the Docker engine${context}${reason === undefined ? "" : `: ${reason}`}`,
      {
        hint: dockerUnavailableHint(),
      },
    );
  }
  const product = engineProduct(server, client.Context);
  return {
    client: { version: client.Version, context: client.Context },
    server: {
      version: server.Version,
      apiVersion: server.ApiVersion,
      os: server.Os,
      arch: server.Arch,
      ...(product === undefined ? {} : { product }),
    },
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function firstLine(text: string): string | undefined {
  const line = text.trim().split("\n")[0]?.trim();
  return line === "" ? undefined : line;
}

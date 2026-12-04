import { constants, hostname } from "node:os";
import { type DockerCliOptions, runDocker } from "./docker.js";
import { closeAllRunEnvironments, HOST_LABEL, PID_LABEL, RUN_LABEL } from "./run-environment.js";

// Three layers make sure a run's containers and networks are removed:
//
// 1. `withRunEnvironment` closes in `finally`: normal returns and errors.
// 2. `installSignalCleanup`: Ctrl+C, SIGTERM and a closed terminal.
// 3. `sweepStaleResources` at start-up: whatever a crash, SIGKILL or power
//    cut left behind, since no code runs in those cases.

const CLEANUP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type CleanupSignal = (typeof CLEANUP_SIGNALS)[number];

export interface SignalCleanupOptions {
  /** Called when a signal arrives, before cleanup, e.g. to print "Cleaning up…". */
  onSignal?: (signal: CleanupSignal) => void;
  /** Give up on cleanup after this long and exit anyway. Default: 20 seconds. */
  timeoutMs?: number;
}

/**
 * On SIGINT, SIGTERM or SIGHUP: close every open run environment, then exit
 * with the conventional 128 + signal number (130 for Ctrl+C). A second
 * signal while cleaning up exits at once; the next start-up's sweep removes
 * what's left. Returns a function that uninstalls the handlers.
 *
 * Listening for a signal replaces Node's default (exit immediately), so the
 * handler must exit itself.
 */
export function installSignalCleanup(options: SignalCleanupOptions = {}): () => void {
  let cleaning = false;
  const handler = (signal: CleanupSignal): void => {
    const code = 128 + constants.signals[signal];
    if (cleaning) process.exit(code);
    cleaning = true;
    options.onSignal?.(signal);
    const giveUp = new Promise((resolve) =>
      setTimeout(resolve, options.timeoutMs ?? 20_000).unref(),
    );
    void Promise.race([closeAllRunEnvironments(), giveUp]).finally(() => process.exit(code));
  };
  for (const signal of CLEANUP_SIGNALS) process.on(signal, handler);
  return () => {
    for (const signal of CLEANUP_SIGNALS) process.off(signal, handler);
  };
}

export interface SweepOptions {
  docker?: DockerCliOptions;
  /** Default: this machine's hostname. */
  host?: string;
  /** Default: asks the OS whether the process exists. Tests pass a stand-in. */
  isAlive?: (pid: number) => boolean;
}

export interface SweepResult {
  removed: { containers: string[]; networks: string[] };
  /** Resources whose owner is still running, or on another machine: not ours to remove. */
  kept: number;
}

/**
 * Removes run resources whose owning Shakedown process no longer exists.
 * Resources owned by a live process (another `shakedown run` in a second
 * terminal) are kept, and so are those created from another machine sharing
 * this Docker engine, since we can't check their process.
 */
export async function sweepStaleResources(options: SweepOptions = {}): Promise<SweepResult> {
  const host = options.host ?? hostname();
  const isAlive = options.isAlive ?? processExists;
  const isStale = (owner: { host: string; pid: string }) =>
    owner.host === host && /^\d+$/.test(owner.pid) && !isAlive(Number(owner.pid));

  const format = `{{.Names}}\t{{.Label "${HOST_LABEL}"}}\t{{.Label "${PID_LABEL}"}}`;
  const containers = await list(
    ["ps", "--all", "--filter", `label=${RUN_LABEL}`, "--format", format],
    options,
  );
  const networks = await list(
    [
      "network",
      "ls",
      "--filter",
      `label=${RUN_LABEL}`,
      "--format",
      format.replace(".Names", ".Name"),
    ],
    options,
  );

  const staleContainers = containers.filter(isStale).map((c) => c.name);
  const staleNetworks = networks.filter(isStale).map((n) => n.name);
  // Containers first: a network can't be removed while something is attached.
  if (staleContainers.length > 0) {
    await runDocker(["rm", "--force", "--volumes", ...staleContainers], options.docker);
  }
  if (staleNetworks.length > 0) {
    await runDocker(["network", "rm", ...staleNetworks], options.docker);
  }
  return {
    removed: { containers: staleContainers, networks: staleNetworks },
    kept: containers.length + networks.length - staleContainers.length - staleNetworks.length,
  };
}

async function list(
  args: string[],
  options: SweepOptions,
): Promise<Array<{ name: string; host: string; pid: string }>> {
  const result = await runDocker(args, options.docker);
  if (result.exitCode !== 0) return [];
  return result.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [name = "", owner = "", pid = ""] = line.split("\t");
      return { name, host: owner, pid };
    });
}

/** Signal 0 checks existence without sending anything. EPERM: it exists, owned by someone else. */
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

import { type HostProbe, type HostTarget, PROBE_TIMEOUT_SEC } from "@shakedownhq/runner";
import { ShakedownError } from "@shakedownhq/schemas";
import { canonicalHost, parseAllowHost, urlPort } from "./allowlist.js";
import type { LoadedConfig } from "./config.js";
import type { DoctorCheck } from "./doctor.js";
import { resolveModel } from "./model-providers.js";
import { loadTasks, type Task } from "./tasks.js";

// `doctor`'s reachability check (ADR 0071, step 7.4): every host a run's
// proxy will need, asked from where the proxy stands. Each outcome other than
// "reachable" is a warning with a hint, not a failure: a network can come
// back, and a host may matter to only some tasks. The run itself still says
// what happened; this says it before any money is spent.

/**
 * The hosts a run's proxy needs, each with its port: agent models, keys'
 * hosts, `allowHosts`, and each task's target URLs and hosts, when the tasks
 * load. Shakedown's own model calls (`helperModel`) leave from this machine,
 * not the proxy, so they aren't here. A bare host is tried on 443.
 */
export function hostTargets(loaded: LoadedConfig, tasks: readonly Task[] = []): HostTarget[] {
  const targets = new Map<string, HostTarget>();
  const add = (rawHost: string, port: number) => {
    const host = canonicalHost(rawHost);
    targets.set(`${host}:${port}`, { host, port });
  };
  const addUrl = (url: string) => {
    const parsed = new URL(url);
    add(parsed.hostname, urlPort(parsed));
  };
  for (const model of loaded.config.models) addUrl(resolveModel(model).baseURL);
  // This machine without a port can't be tried: allowHosts names its port.
  const remote = (host: string) => canonicalHost(host) !== "localhost";
  for (const secret of loaded.config.secrets) {
    for (const host of secret.hosts) if (remote(host)) add(host, 443);
  }
  for (const entry of loaded.config.allowHosts) {
    const { host, port } = parseAllowHost(entry);
    add(host, port ?? 443);
  }
  for (const task of tasks) {
    const { target, hosts } = task.manifest;
    for (const url of [target.docsUrl, target.llmsTxtUrl, target.openApiUrl]) {
      if (url !== undefined) addUrl(url);
    }
    for (const host of hosts) if (remote(host)) add(host, 443);
  }
  return [...targets.values()];
}

/** The project's tasks, or none when they don't load: `doctor` doesn't check tasks. */
export function tasksIfAny(loaded: LoadedConfig): Task[] {
  try {
    return loadTasks(loaded.paths.tasksDir);
  } catch (error) {
    if (error instanceof ShakedownError) return [];
    throw error;
  }
}

/** One passing line for the hosts that answered, and a warning with a hint for each that didn't. */
export function reachabilityChecks(probes: readonly HostProbe[]): DoctorCheck[] {
  const reachable = probes.filter((p) => p.outcome === "reachable");
  const checks: DoctorCheck[] = [];
  if (reachable.length > 0) {
    const names = reachable.map(label);
    checks.push({
      status: "pass",
      summary: `Reachable from Docker: ${names.join(", ")}`,
    });
  }
  for (const probe of probes) {
    if (probe.outcome !== "reachable") checks.push(unreachable(probe));
  }
  return checks;
}

function label({ host, port }: HostTarget): string {
  return port === 443 && host !== "localhost" ? host : `${host}:${port}`;
}

function unreachable(probe: HostProbe): DoctorCheck {
  const { host, port } = probe;
  const local = host === "localhost";
  const name = label(probe);
  switch (probe.outcome) {
    case "dns-failed":
      return {
        status: "warn",
        summary: `${name}: the name doesn't resolve from Docker`,
        hint: `Check the spelling. If ${host} is only on a VPN or private DNS, connect the VPN and try again. Docker Desktop and OrbStack look names up through this machine; a Linux engine may need the VPN's DNS server under "dns" in /etc/docker/daemon.json.`,
      };
    case "refused":
      return {
        status: "warn",
        summary: local
          ? `${name}: nothing listens on port ${port} on this machine`
          : `${name}: ${host} refused the connection on port ${port}`,
        hint: local
          ? `Start the server before the run. On Linux it must listen on all addresses (0.0.0.0), not only 127.0.0.1.`
          : `${host} is up but nothing listens on port ${port}. Check the port in the config, or whether the service is running.`,
      };
    default: {
      const detail = probe.detail === undefined ? "" : ` (${probe.detail})`;
      return {
        status: "warn",
        summary: `${name}: no answer within ${PROBE_TIMEOUT_SEC}s${detail}`,
        hint: local
          ? "A firewall on this machine may block containers from reaching that port."
          : `A firewall may drop the connection, or ${host} is on a VPN that Docker's traffic doesn't go through: on a Linux engine, containers may not use the VPN.`,
      };
    }
  }
}

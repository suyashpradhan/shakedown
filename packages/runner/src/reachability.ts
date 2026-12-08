import { ShakedownError } from "@shakedownhq/schemas";
import { z } from "zod";
import { type DockerCliOptions, runDocker } from "./docker.js";
import { imageRef, PROXY_IMAGE } from "./images.js";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import { HOST_MACHINE } from "./run-environment.js";

// Can the proxy reach each host a run needs (ADR 0071, step 7.4)? A VPN or
// private DNS that this machine uses may not reach containers, and a server
// on this machine may listen where Docker can't reach it. Each problem fails
// every task the same way, and the report blames the docs. So `doctor` asks
// from where the proxy stands: a throwaway container from the proxy image, on
// Docker's default network, mapping the host machine the way a run does. It
// resolves each name and opens a TCP connection, nothing more: no request is
// sent, and no key is involved.

export type Reachability = "reachable" | "dns-failed" | "refused" | "no-answer";

export interface HostTarget {
  /** As the config names it; `localhost` is this machine. */
  host: string;
  port: number;
}

export interface HostProbe extends HostTarget {
  outcome: Reachability;
  /** The system's own words, for `dns-failed` and `no-answer`. */
  detail?: string;
}

/** How long one connection may take before it counts as no answer. */
export const PROBE_TIMEOUT_SEC = 5;

// Reads [{host, connect, port}] on stdin, prints the outcomes as one JSON
// array. Each address a name resolves to is tried; one that connects is
// enough, a refusal beats silence.
const SCRIPT = `
import json, socket, sys
from concurrent.futures import ThreadPoolExecutor

TIMEOUT = float(sys.argv[1])
RANK = {"reachable": 3, "refused": 2, "no-answer": 1}

def probe(target):
    out = {"host": target["host"], "port": target["port"]}
    try:
        infos = socket.getaddrinfo(target["connect"], target["port"], type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as error:
        return {**out, "outcome": "dns-failed", "detail": str(error)}
    best, detail = "no-answer", None
    for family, kind, proto, _, address in infos:
        sock = socket.socket(family, kind, proto)
        sock.settimeout(TIMEOUT)
        try:
            sock.connect(address)
            return {**out, "outcome": "reachable"}
        except ConnectionRefusedError:
            best = "refused"
        except OSError as error:
            detail = detail or (str(error) or "timed out")
        finally:
            sock.close()
    return {**out, "outcome": best, **({"detail": detail} if best == "no-answer" and detail else {})}

targets = json.load(sys.stdin)
with ThreadPoolExecutor(max_workers=16) as pool:
    print(json.dumps(list(pool.map(probe, targets))))
`;

const ProbeOutputSchema = z.array(
  z.object({
    host: z.string(),
    port: z.number(),
    outcome: z.enum(["reachable", "dns-failed", "refused", "no-answer"]),
    detail: z.string().optional(),
  }),
);

export interface ProbeHostsOptions extends DockerCliOptions {
  /** Default: the proxy image, which must already exist. */
  image?: string;
  /** Per connection. Default: {@link PROBE_TIMEOUT_SEC}. */
  timeoutSec?: number;
}

/**
 * Resolves and connects to each target from a container on Docker's default
 * network, the proxy's view of the world. `localhost` is tried at the host
 * machine, as a run forwards it.
 *
 * @throws ShakedownError `DOCKER_UNAVAILABLE` if Docker can't run the probe, `SANDBOX_FAILED` if it runs but answers nonsense
 */
export async function probeHosts(
  targets: readonly HostTarget[],
  options: ProbeHostsOptions = {},
): Promise<HostProbe[]> {
  if (targets.length === 0) return [];
  const timeoutSec = options.timeoutSec ?? PROBE_TIMEOUT_SEC;
  const input = targets.map(({ host, port }) => ({
    host,
    port,
    connect: host === "localhost" ? HOST_MACHINE : host,
  }));
  const result = await runDocker(
    [
      "run",
      "--rm",
      "-i",
      "--label",
      `${DOCKER_LABEL_PREFIX}.role=probe`,
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--memory",
      "256m",
      "--add-host",
      `${HOST_MACHINE}:host-gateway`,
      "--entrypoint",
      "python3",
      options.image ?? imageRef(PROXY_IMAGE),
      "-c",
      SCRIPT,
      String(timeoutSec),
    ],
    {
      ...options,
      input: Buffer.from(JSON.stringify(input)),
      // Container start, plus a timeout per address for the slowest name.
      timeoutMs: options.timeoutMs ?? 30_000 + timeoutSec * 4_000,
    },
  );
  if (result.exitCode !== 0) {
    throw new ShakedownError(
      "DOCKER_UNAVAILABLE",
      `the reachability probe failed: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
      { hint: "Check that Docker is running and can start containers, then retry." },
    );
  }
  let output: unknown;
  try {
    output = JSON.parse(result.stdout);
  } catch {
    output = undefined;
  }
  const parsed = ProbeOutputSchema.safeParse(output);
  if (!parsed.success) {
    throw new ShakedownError(
      "SANDBOX_FAILED",
      "the reachability probe printed an unexpected answer",
      {
        hint: "Rebuild the proxy image (docker image rm it; the next run rebuilds it), then run doctor again.",
      },
    );
  }
  return parsed.data.map(({ detail, ...probe }) =>
    detail === undefined ? probe : { ...probe, detail },
  );
}

import { isLoopbackName, ShakedownError } from "@shakedownhq/schemas";

// What a run's sandbox may reach, host by host, with ports (ADR 0071). A host
// on ports 80 and 443 needs no list. Any other port is added to those two.
// The user's machine (`localhost`, `127.0.0.1`, `::1`) is different: inside
// the sandbox localhost is the sandbox, so the proxy forwards it to the host
// machine, and only for the ports named, never 80 or 443 by default.

export type HostCategory = "llm" | "target" | "other";

/** The proxy's name for this machine: `127.0.0.1` and `::1` mean `localhost` too. */
export function canonicalHost(host: string): string {
  const bare = host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return bare === "::1" || isLoopbackName(bare) ? "localhost" : bare;
}

/** The port a URL names or implies. */
export function urlPort(url: URL): number {
  return url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
}

/** `api.example.com` or `host:port`, as `allowHosts` holds them. */
export function parseAllowHost(value: string): { host: string; port: number | undefined } {
  const [host = "", port] = value.split(":");
  return { host, port: port === undefined ? undefined : Number(port) };
}

export interface AllowEntry {
  host: string;
  category: HostCategory;
  /** Undefined: 80 and 443. */
  ports?: number[];
}

export class Allowlist {
  readonly #entries = new Map<string, { category: HostCategory; ports: Set<number> | undefined }>();

  /**
   * Allows `host`, on `port` if given (else 80 and 443). The first category
   * a host is added with stays. `what` names the setting in errors.
   *
   * @throws ShakedownError `INVALID_CONFIG` for this machine without a port of 1024 or above
   */
  add(rawHost: string, category: HostCategory, port: number | undefined, what: string): void {
    const host = canonicalHost(rawHost);
    const local = host === "localhost";
    if (local && (port === undefined || port < 1024)) {
      throw new ShakedownError(
        "INVALID_CONFIG",
        `${what} is on this machine${port === undefined ? "" : ` at port ${port}`}: the sandbox reaches it only on a port of 1024 or above`,
        {
          hint: "Run the local server on its own port, e.g. http://localhost:3000, and name that port.",
        },
      );
    }
    const entry = this.#entries.get(host) ?? {
      category,
      ports: local ? new Set<number>() : undefined,
    };
    if (port !== undefined && (local || (port !== 80 && port !== 443))) {
      entry.ports ??= new Set([80, 443]);
      entry.ports.add(port);
    }
    this.#entries.set(host, entry);
  }

  /** Adds a URL's host and port. */
  addUrl(url: string, category: HostCategory, what: string): void {
    const parsed = new URL(url);
    this.add(parsed.hostname, category, urlPort(parsed), what);
  }

  entries(): AllowEntry[] {
    return [...this.#entries].map(([host, { category, ports }]) => ({
      host,
      category,
      ...(ports === undefined ? {} : { ports: [...ports].sort((a, b) => a - b) }),
    }));
  }
}

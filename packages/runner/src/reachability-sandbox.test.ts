import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureImage, PROXY_IMAGE } from "./images.js";
import { type HostProbe, probeHosts } from "./reachability.js";

// The reachability probe against the real engine, offline: each outcome
// comes from something on this machine or from names and addresses that
// never answer, so no outside network is needed.
//
// - reachable: a server on this machine, as localhost:<port>
// - refused: a port on this machine where nothing listens
// - dns-failed: a name under .invalid, which never resolves (RFC 6761)
// - no-answer: 192.0.2.1, reserved for documentation (RFC 5737), never routed

const LISTEN_ON = process.platform === "linux" ? "0.0.0.0" : "127.0.0.1";

let server: Server;
let port: number;
let freePort: number;
let probes: HostProbe[];

async function listen(): Promise<[Server, number]> {
  const s = createServer((_req, res) => res.end("ok"));
  await new Promise<void>((resolve) => s.listen(0, LISTEN_ON, resolve));
  return [s, (s.address() as AddressInfo).port];
}

beforeAll(async () => {
  await ensureImage(PROXY_IMAGE, { timeoutMs: 600_000 });
  [server, port] = await listen();
  // A port that was free a moment ago, and closed again: nothing listens there.
  const [spare, sparePort] = await listen();
  freePort = sparePort;
  await new Promise((resolve) => spare.close(resolve));
  probes = await probeHosts(
    [
      { host: "localhost", port },
      { host: "localhost", port: freePort },
      { host: "api.staging.shakedown.invalid", port: 443 },
      { host: "192.0.2.1", port: 443 },
    ],
    { timeoutSec: 2 },
  );
}, 600_000);

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
});

describe("probeHosts (real Docker, offline)", () => {
  it("reaches a server on this machine as localhost:<port>", () => {
    expect(probes[0]).toEqual({ host: "localhost", port, outcome: "reachable" });
  });

  it("says when nothing listens on a port on this machine", () => {
    expect(probes[1]).toEqual({ host: "localhost", port: freePort, outcome: "refused" });
  });

  it("says when a name doesn't resolve", () => {
    expect(probes[2]).toMatchObject({
      host: "api.staging.shakedown.invalid",
      port: 443,
      outcome: "dns-failed",
    });
  });

  it("says when an address never answers", () => {
    expect(probes[3]).toMatchObject({ host: "192.0.2.1", port: 443, outcome: "no-answer" });
  });

  it("returns nothing for nothing, without starting a container", async () => {
    expect(await probeHosts([], { binary: "/nonexistent/docker" })).toEqual([]);
  });
});

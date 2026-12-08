import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpExchangeSchema } from "@shakedownhq/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runDocker } from "./docker.js";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import { ROLE_LABEL, RUN_LABEL, RunEnvironment } from "./run-environment.js";

// A server on the user's machine, reached from the real sandbox as
// localhost:<port> (ADR 0071). The sandbox still has no route out: its
// tunnel goes to the proxy, which checks the port, records the request and
// forwards it to the host machine. A second server on this machine, on a port
// the run doesn't list, must stay out of reach.
//
// On a Linux engine the host machine is the bridge's gateway, which doesn't
// reach a server listening on 127.0.0.1 only; Docker Desktop's does.
const LISTEN_ON = process.platform === "linux" ? "0.0.0.0" : "127.0.0.1";

// A made-up key for a server on this machine, as an in-house API would have.
const LOCAL_KEY = "inhouse_test_REALVALUE0123456789";
const LOCAL_PLACEHOLDER = "inhouse_test_shakedown_placeholder_0001";

const seen: Array<{ url: string; host: string | undefined }> = [];
const keys: Array<string | undefined> = [];
let allowed: Server;
let other: Server;
let allowedPort: number;
let otherPort: number;
let run: RunEnvironment;
let runId: string;
const work = mkdtempSync(join(tmpdir(), "shakedown-local-hosts-"));

async function serve(text: string): Promise<[Server, number]> {
  const server = createServer((req, res) => {
    seen.push({ url: req.url ?? "", host: req.headers.host });
    if (req.url === "/with-key") keys.push(req.headers["x-api-key"] as string | undefined);
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(text);
  });
  await new Promise<void>((resolve) => server.listen(0, LISTEN_ON, resolve));
  return [server, (server.address() as AddressInfo).port];
}

beforeAll(async () => {
  [allowed, allowedPort] = await serve("hello from the host");
  [other, otherPort] = await serve("this should be out of reach");
  runId = `test-local-hosts-${process.pid}-${Date.now()}`;
  run = await RunEnvironment.start({
    runId,
    proxy: {
      allow: [{ host: "localhost", ports: [allowedPort], category: "target" }],
      secrets: [
        {
          name: "INHOUSE_KEY",
          placeholder: LOCAL_PLACEHOLDER,
          value: LOCAL_KEY,
          hosts: ["localhost"],
        },
      ],
    },
    env: { INHOUSE_KEY: LOCAL_PLACEHOLDER },
    labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "local-hosts" },
  });
}, 300_000);

afterAll(async () => {
  await run?.close();
  await new Promise((resolve) => allowed?.close(resolve));
  await new Promise((resolve) => other?.close(resolve));
  rmSync(work, { recursive: true, force: true });
});

const sh = (script: string) => run.exec(["sh", "-c", script], { timeoutMs: 30_000 });

describe("localhost:<port> in the sandbox is the user's machine, for listed ports only", () => {
  it("reaches the host's server with curl, with the Host header the agent wrote", async () => {
    const result = await sh(`curl -s http://localhost:${allowedPort}/from-curl`);
    expect(result.stdout).toBe("hello from the host");
    expect(seen).toContainEqual({ url: "/from-curl", host: `localhost:${allowedPort}` });
  });

  it("swaps in a key scoped to localhost over plain http, and the sandbox never holds it", async () => {
    const result = await sh(
      `curl -s -H "x-api-key: $INHOUSE_KEY" http://localhost:${allowedPort}/with-key; echo; echo "$INHOUSE_KEY"`,
    );
    expect(result.stdout).toBe(`hello from the host\n${LOCAL_PLACEHOLDER}\n`);
    expect(keys).toEqual([LOCAL_KEY]);
  });

  it("reaches it with Node's fetch, and on 127.0.0.1 too", async () => {
    const result = await sh(
      `node -e 'fetch("http://127.0.0.1:${allowedPort}/from-node").then(r => r.text()).then(t => process.stdout.write(t))'`,
    );
    expect(result.stdout).toBe("hello from the host");
    expect(seen.map((s) => s.url)).toContain("/from-node");
  });

  it("records the requests as localhost:<port>, like any other traffic", async () => {
    const file = join(work, "http.jsonl");
    await run.copyRecords(file);
    const records = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => HttpExchangeSchema.parse(JSON.parse(line)));
    const curl = records.find((r) => r.request.url.endsWith("/from-curl"));
    expect(curl?.request.url).toBe(`http://localhost:${allowedPort}/from-curl`);
    expect(curl?.response?.status).toBe(200);
    expect(curl?.blocked).toBeUndefined();
  });

  it("refuses any other port on the host, directly or through the proxy", async () => {
    const before = seen.length;
    const direct = await sh(
      `curl -s -o /dev/null -w '%{http_code}' http://localhost:${otherPort}/`,
    );
    expect(direct.stdout).toBe("000"); // nothing listens there in the sandbox
    const proxied = await sh(
      `curl -s --noproxy '' -x http://shakedown-proxy:8080 http://localhost:${otherPort}/`,
    );
    expect(proxied.stdout).toContain(
      `Blocked by Shakedown: port ${otherPort} is not allowed for localhost`,
    );
    expect(seen.length).toBe(before);
  });

  it("gives no other way to the host machine", async () => {
    const before = seen.length;
    const named = await sh(`curl -s http://host.docker.internal:${allowedPort}/`);
    expect(named.stdout).toContain(
      "Blocked by Shakedown: host.docker.internal is not in the allowlist",
    );
    const direct = await sh(
      `curl -s --noproxy '*' --max-time 5 -o /dev/null -w '%{http_code}' http://host.docker.internal:${allowedPort}/`,
    );
    expect(direct.stdout).toBe("000");
    expect(seen.length).toBe(before);
  });

  it("names the host machine on the proxy only: Linux engines don't name it themselves", async () => {
    const extraHosts = async (role: string) => {
      const ids = await runDocker([
        "ps",
        "-q",
        "--filter",
        `label=${RUN_LABEL}=${runId}`,
        "--filter",
        `label=${ROLE_LABEL}=${role}`,
      ]);
      const inspected = await runDocker([
        "inspect",
        "--format",
        "{{json .HostConfig.ExtraHosts}}",
        ids.stdout.trim(),
      ]);
      return JSON.parse(inspected.stdout) as string[] | null;
    };
    expect(await extraHosts("proxy")).toEqual(["host.docker.internal:host-gateway"]);
    expect(await extraHosts("sandbox")).toBeNull();
  });
});

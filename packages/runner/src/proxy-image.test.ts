import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpExchangeSchema } from "@shakedown-dev/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runDocker } from "./docker.js";
import { ensureImage, imageRef, PROXY_IMAGE } from "./images.js";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import {
  makePlaceholder,
  PROXY_CA_CERT_PATH,
  PROXY_CONFIG_PATH,
  PROXY_PORT,
  PROXY_READY_LINE,
  PROXY_RECORDS_PATH,
  ProxyConfigSchema,
} from "./proxy.js";

// Integration tests against the real proxy image: build it, run it, and send
// traffic through it to a small echo server on this machine. The proxy
// reaches that server as host.docker.internal (and other.test, a second name
// for the same server, to test key scoping).

const REAL = "sk_test_fake_real_value_for_proxy_tests_0042";
const PLACEHOLDER = makePlaceholder(REAL);
const LABEL = `${DOCKER_LABEL_PREFIX}.test=proxy-image`;

let ref: string;
let container: string;
let proxyPort: number;
let upstream: Server;
let upstreamPort: number;
const received: Array<{ host: string | undefined; authorization: string | undefined }> = [];
const work = mkdtempSync(join(tmpdir(), "shakedown-proxy-"));

async function docker(...args: string[]) {
  const result = await runDocker(args);
  if (result.exitCode !== 0) {
    throw new Error(`docker ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

async function waitForReady(id: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const logs = await runDocker(["logs", id]);
    if (logs.stdout.includes(PROXY_READY_LINE)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`proxy not ready: ${(await runDocker(["logs", id])).stderr}`);
}

interface Reply {
  status: number;
  headers: IncomingMessage["headers"];
  body: string;
}

/** A plain-HTTP request through the proxy, the way an HTTP_PROXY-aware client sends it. */
function viaProxy(url: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: proxyPort,
        method: "GET",
        path: url,
        headers: { host: new URL(url).host, ...headers },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** An HTTPS client's first step: CONNECT host:port. Returns the proxy's status. */
function connectVia(target: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: proxyPort, method: "CONNECT", path: target });
    req.on("connect", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  ({ ref } = await ensureImage(PROXY_IMAGE));

  upstream = createServer((req, res) => {
    received.push({ host: req.headers.host, authorization: req.headers.authorization });
    // Echo the credential back, like a misbehaving API might: the proxy must
    // not let the real value reach the agent.
    res.setHeader("content-type", "application/json");
    res.setHeader("x-echo-authorization", req.headers.authorization ?? "");
    res.end(JSON.stringify({ path: req.url, authorization: req.headers.authorization ?? null }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "0.0.0.0", resolve));
  upstreamPort = (upstream.address() as AddressInfo).port;

  const config = ProxyConfigSchema.parse({
    allow: [
      { host: "host.docker.internal", ports: [upstreamPort], category: "target" },
      { host: "other.test", ports: [upstreamPort], category: "other" },
    ],
    secrets: [
      {
        name: "STRIPE_SECRET_KEY",
        placeholder: PLACEHOLDER,
        value: REAL,
        hosts: ["host.docker.internal"],
      },
    ],
  });
  // The config holds a real value: a private folder on the host, readable file
  // inside the container (docker cp keeps the mode; the addon runs as non-root).
  const secretDir = join(work, "secret");
  mkdirSync(secretDir, { mode: 0o700 });
  const configFile = join(secretDir, "proxy.json");
  writeFileSync(configFile, JSON.stringify(config));
  chmodSync(configFile, 0o644);

  container = await docker(
    "create",
    "--label",
    LABEL,
    "--add-host",
    "host.docker.internal:host-gateway",
    "--add-host",
    "other.test:host-gateway",
    "--publish",
    `127.0.0.1::${PROXY_PORT}`,
    ref,
  );
  await docker("cp", configFile, `${container}:${PROXY_CONFIG_PATH}`);
  rmSync(secretDir, { recursive: true, force: true });
  await docker("start", container);
  await waitForReady(container);
  const mapping = await docker("port", container, `${PROXY_PORT}/tcp`);
  proxyPort = Number(mapping.split("\n")[0]?.split(":").pop());
}, 600_000);

afterAll(async () => {
  if (container) await runDocker(["rm", "--force", container]);
  await new Promise((resolve) => upstream?.close(resolve));
  rmSync(work, { recursive: true, force: true });
});

describe("proxy image (real mitmproxy)", () => {
  it("passes the addon's own unit tests inside the image", async () => {
    const result = await runDocker([
      "run",
      "--rm",
      "--label",
      LABEL,
      "--entrypoint",
      "python3",
      "--env",
      "SHAKEDOWN_ADDON=/opt/shakedown/shakedown_proxy.py",
      "--volume",
      `${PROXY_IMAGE.dir}:/tests:ro`,
      imageRef(PROXY_IMAGE),
      "/tests/test_shakedown_proxy.py",
    ]);
    expect(result.stderr).toMatch(/\nOK\n?$/);
    expect(result.exitCode).toBe(0);
  }, 60_000);

  it("sends the real key upstream but hands the agent only the placeholder", async () => {
    const reply = await viaProxy(`http://host.docker.internal:${upstreamPort}/v1/charges`, {
      authorization: `Bearer ${PLACEHOLDER}`,
    });
    expect(reply.status).toBe(200);
    expect(received.at(-1)?.authorization).toBe(`Bearer ${REAL}`);
    expect(reply.headers["x-echo-authorization"]).toBe(`Bearer ${PLACEHOLDER}`);
    expect(reply.body).toContain(PLACEHOLDER);
    expect(reply.body).not.toContain(REAL);
  });

  it("withholds the key from an allowed host outside its scope", async () => {
    await viaProxy(`http://other.test:${upstreamPort}/collect`, {
      authorization: `Bearer ${PLACEHOLDER}`,
    });
    expect(received.at(-1)).toMatchObject({ authorization: `Bearer ${PLACEHOLDER}` });
  });

  it("refuses hosts that aren't allowed, without contacting them", async () => {
    const before = received.length;
    const reply = await viaProxy("http://evil.example/steal");
    expect(reply.status).toBe(403);
    expect(reply.body).toContain("Blocked by Shakedown: evil.example is not in the allowlist");
    expect(received.length).toBe(before);
  });

  it("refuses an allowed host on a port that isn't allowed", async () => {
    expect((await viaProxy("http://host.docker.internal:1/")).status).toBe(403);
  });

  it("refuses HTTPS to an unknown host at CONNECT, before any TLS", async () => {
    expect(await connectVia("evil.example:443")).toBe(403);
  });

  it("generates its own CA, whose certificate the sandbox will trust", async () => {
    const pem = await docker("exec", container, "cat", PROXY_CA_CERT_PATH);
    expect(pem).toMatch(/^-----BEGIN CERTIFICATE-----/);
  });

  it("records every exchange in the shared schema, with no real key anywhere", async () => {
    const out = join(work, "http.jsonl");
    await docker("cp", `${container}:${PROXY_RECORDS_PATH}`, out);
    const text = readFileSync(out, "utf8");
    expect(text).not.toContain(REAL);

    const records = text
      .trim()
      .split("\n")
      .map((line) => HttpExchangeSchema.parse(JSON.parse(line)));
    const swapped = records.find((r) => r.request.url.endsWith("/v1/charges"));
    expect(swapped?.request.headers.authorization ?? swapped?.request.headers.Authorization).toBe(
      `Bearer ${PLACEHOLDER}`,
    );
    expect(swapped?.secrets).toEqual({ swapped: ["STRIPE_SECRET_KEY"], withheld: [] });
    expect(swapped?.category).toBe("target");
    expect(records.find((r) => r.request.url.endsWith("/collect"))?.secrets?.withheld).toEqual([
      "STRIPE_SECRET_KEY",
    ]);
    const blocked = records.filter((r) => r.blocked !== undefined).map((r) => r.request.host);
    expect(blocked).toEqual(expect.arrayContaining(["evil.example"]));
  });

  it("never prints a real key to its own logs", async () => {
    const logs = await runDocker(["logs", container]);
    expect(`${logs.stdout}${logs.stderr}`).not.toContain(REAL);
  });

  it("fails closed: without a config it exits instead of running as an open proxy", async () => {
    const result = await runDocker(["run", "--rm", "--label", LABEL, imageRef(PROXY_IMAGE)], {
      timeoutMs: 30_000,
    });
    expect(result.exitCode).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("proxy.json");
  }, 40_000);
});

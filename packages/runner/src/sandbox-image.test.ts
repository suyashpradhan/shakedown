import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpExchangeSchema } from "@shakedown-dev/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runDocker } from "./docker.js";
import { ensureImage, PROXY_IMAGE, SANDBOX_IMAGE } from "./images.js";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import {
  PROXY_CA_CERT_PATH,
  PROXY_CONFIG_PATH,
  PROXY_HOSTNAME,
  PROXY_READY_LINE,
  PROXY_RECORDS_PATH,
  ProxyConfigSchema,
} from "./proxy.js";
import {
  OPENCODE_VERSION,
  SANDBOX_CA_CERT_PATH,
  SANDBOX_PROXY_URL,
  SANDBOX_USER,
  SANDBOX_WORKDIR,
} from "./sandbox.js";

// Integration tests against the real sandbox image, behind the real proxy, on
// an internal network (no route anywhere else), the way a run will be wired.
//
// The test target, api.example.test, is allowed by the proxy but doesn't
// exist, so the proxy answers 502 Bad Gateway. A client only sees that 502 if
// it accepted the proxy's certificate first, so "502" means "TLS through the
// proxy works", without needing the internet.

const LABEL = `${DOCKER_LABEL_PREFIX}.test=sandbox-image`;
const TARGET = "https://api.example.test";
const work = mkdtempSync(join(tmpdir(), "shakedown-sandbox-"));
const caFile = join(work, "proxy-ca.pem");

let sandboxRef: string;
let network: string;
let proxy: string;

async function docker(...args: string[]): Promise<string> {
  const result = await runDocker(args, { timeoutMs: 60_000 });
  if (result.exitCode !== 0) {
    throw new Error(`docker ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

async function waitForReady(id: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await runDocker(["logs", id])).stdout.includes(PROXY_READY_LINE)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`proxy not ready: ${(await runDocker(["logs", id])).stderr}`);
}

/**
 * Runs `script` in a fresh sandbox on the test network. With `ca`, the proxy's
 * CA certificate is copied in first, as the runner does before every run.
 */
async function inSandbox(script: string, { ca }: { ca: boolean }): Promise<string> {
  const id = await docker(
    "create",
    "--label",
    LABEL,
    "--network",
    network,
    sandboxRef,
    "sh",
    "-c",
    script,
  );
  try {
    if (ca) await docker("cp", caFile, `${id}:${SANDBOX_CA_CERT_PATH}`);
    const result = await runDocker(["start", "--attach", id], { timeoutMs: 90_000 });
    return result.stdout;
  } finally {
    await runDocker(["rm", "--force", id]);
  }
}

// One HTTPS request from each client an agent is likely to use. Each prints
// `<client> <status>`, or `<client> error <reason>`.
const fetchFrom = (name: string) =>
  `fetch('${TARGET}/v1/ping').then(r => console.log('${name}', r.status), e => console.log('${name}', 'error', e.cause?.code ?? e.code ?? e.message))`;
const CLIENTS = [
  `curl --silent --output /dev/null --write-out 'curl %{http_code}\\n' ${TARGET}/v1/ping`,
  `node -e "${fetchFrom("node")}"`,
  // An agent a library makes for itself, as Stripe's SDK does. Without
  // env-proxy.cjs it ignores the proxy variables and fails with EAI_AGAIN.
  `node -e "const https = require('https'); const agent = new https.Agent({ keepAlive: true }); https.get('${TARGET}/v1/ping', { agent }, (r) => { console.log('node-agent', r.statusCode); r.resume(); agent.destroy(); }).on('error', (e) => console.log('node-agent', 'error', e.code))"`,
  // OpenCode is a compiled Bun program; BUN_BE_BUN=1 makes it act as `bun`,
  // so this tests the exact runtime OpenCode makes its requests with.
  `BUN_BE_BUN=1 opencode -e "${fetchFrom("bun")}"`,
  `git ls-remote ${TARGET}/repo.git 2>&1 | grep -q 'error: 502' && echo 'git 502' || echo 'git failed'`,
].join("\n");

function results(output: string): Record<string, string> {
  return Object.fromEntries(
    output
      .trim()
      .split("\n")
      .map((line) => line.split(" "))
      .map(([client = "", ...rest]) => [client, rest.join(" ")]),
  );
}

beforeAll(async () => {
  const [proxyImage, sandboxImage] = await Promise.all([
    ensureImage(PROXY_IMAGE),
    ensureImage(SANDBOX_IMAGE),
  ]);
  sandboxRef = sandboxImage.ref;

  network = await docker(
    "network",
    "create",
    "--internal",
    "--label",
    LABEL,
    `shakedown-test-${process.pid}-${Date.now()}`,
  );

  const config = ProxyConfigSchema.parse({
    allow: [{ host: "api.example.test", category: "target" }],
    secrets: [],
  });
  const configDir = join(work, "config");
  mkdirSync(configDir, { mode: 0o700 });
  const configFile = join(configDir, "proxy.json");
  writeFileSync(configFile, JSON.stringify(config));
  chmodSync(configFile, 0o644);

  proxy = await docker(
    "create",
    "--label",
    LABEL,
    "--network",
    network,
    "--network-alias",
    PROXY_HOSTNAME,
    proxyImage.ref,
  );
  await docker("cp", configFile, `${proxy}:${PROXY_CONFIG_PATH}`);
  await docker("start", proxy);
  await waitForReady(proxy);
  // The certificate only: the CA's private key stays in the proxy container.
  await docker("cp", `${proxy}:${PROXY_CA_CERT_PATH}`, caFile);
}, 900_000);

afterAll(async () => {
  if (proxy) await runDocker(["rm", "--force", proxy]);
  if (network) await runDocker(["network", "rm", network]);
  rmSync(work, { recursive: true, force: true });
});

describe("sandbox image (real OpenCode, behind the real proxy)", () => {
  it(`runs OpenCode ${OPENCODE_VERSION} as an unprivileged user, with ripgrep on PATH`, async () => {
    const out = await docker(
      "run",
      "--rm",
      "--label",
      LABEL,
      sandboxRef,
      "sh",
      "-c",
      "opencode --version; id -u; id -g; pwd; command -v rg",
    );
    expect(out.split("\n")).toEqual([
      OPENCODE_VERSION,
      String(SANDBOX_USER.uid),
      String(SANDBOX_USER.gid),
      SANDBOX_WORKDIR,
      "/usr/bin/rg",
    ]);
  }, 60_000);

  it("points its proxy variables and trust store where the runner expects", async () => {
    const env: string[] = JSON.parse(
      await docker("image", "inspect", "--format", "{{json .Config.Env}}", sandboxRef),
    );
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
      expect(env).toContain(`${name}=${SANDBOX_PROXY_URL}`);
    }
    expect(env).toContain(`NODE_EXTRA_CA_CERTS=${SANDBOX_CA_CERT_PATH}`);
    expect(env).toContain("NODE_USE_ENV_PROXY=1");
    expect(env).toContain("NODE_OPTIONS=--require /opt/shakedown/env-proxy.cjs");
    // OpenCode's own downloads, which would reach beyond the model provider.
    for (const flag of [
      "OPENCODE_DISABLE_AUTOUPDATE",
      "OPENCODE_DISABLE_LSP_DOWNLOAD",
      "OPENCODE_DISABLE_MODELS_FETCH",
      "OPENCODE_DISABLE_DEFAULT_PLUGINS",
    ]) {
      expect(env).toContain(`${flag}=1`);
    }

    // The system trust store is the proxy CA and nothing else.
    const out = await docker(
      "run",
      "--rm",
      "--label",
      LABEL,
      sandboxRef,
      "sh",
      "-c",
      "ls /etc/ssl/certs; readlink /etc/ssl/certs/ca-certificates.crt",
    );
    expect(out.split("\n")).toEqual(["ca-certificates.crt", SANDBOX_CA_CERT_PATH]);
  }, 60_000);

  it("has OpenCode's plugin package installed already, at the matching version", async () => {
    const out = await docker(
      "run",
      "--rm",
      "--label",
      LABEL,
      sandboxRef,
      "node",
      "-p",
      "require('/home/node/.config/opencode/node_modules/@opencode-ai/plugin/package.json').version",
    );
    expect(out).toBe(OPENCODE_VERSION);
  }, 60_000);

  it("with the run's CA, curl, Node, Bun and git all get through the proxy", async () => {
    expect(results(await inSandbox(CLIENTS, { ca: true }))).toEqual({
      curl: "502",
      node: "502",
      "node-agent": "502",
      bun: "502",
      git: "502",
    });
  }, 120_000);

  it("without it, nothing verifies: no client trusts a public CA, or anything else", async () => {
    const outcome = results(await inSandbox(CLIENTS, { ca: false }));
    expect(Object.keys(outcome).sort()).toEqual(["bun", "curl", "git", "node", "node-agent"]);
    expect(outcome.curl).toBe("000");
    expect(outcome.git).toBe("failed");
    expect(outcome.node).toMatch(/^error /);
    expect(outcome["node-agent"]).toMatch(/^error /);
    expect(outcome.bun).toMatch(/^error /);
  }, 120_000);

  it("every request went through the proxy, which recorded it", async () => {
    const out = join(work, "http.jsonl");
    await docker("cp", `${proxy}:${PROXY_RECORDS_PATH}`, out);
    const records = readFileSync(out, "utf8")
      .trim()
      .split("\n")
      .map((line) => HttpExchangeSchema.parse(JSON.parse(line)));
    const toTarget = records.filter((r) => r.request.host === "api.example.test");
    // curl, node, node-agent, bun and git from the run with the CA (git asks for /info/refs).
    const paths = toTarget.map((r) => new URL(r.request.url).pathname);
    expect(paths.filter((p) => p === "/v1/ping")).toHaveLength(4);
    expect(paths.some((p) => p.startsWith("/repo.git/"))).toBe(true);
  });
});

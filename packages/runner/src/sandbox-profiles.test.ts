import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShakedownError } from "@shakedownhq/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runDocker } from "./docker.js";
import {
  customSandboxImage,
  ensureImage,
  GO_SANDBOX_IMAGE,
  imageRef,
  PROXY_IMAGE,
  PYTHON_SANDBOX_IMAGE,
  SANDBOX_BASE_LABEL,
  SANDBOX_IMAGE,
} from "./images.js";
import { DOCKER_LABEL_PREFIX } from "./labels.js";
import {
  PROXY_CA_CERT_PATH,
  PROXY_CONFIG_PATH,
  PROXY_HOSTNAME,
  PROXY_READY_LINE,
  ProxyConfigSchema,
} from "./proxy.js";
import { SANDBOX_CA_CERT_PATH } from "./sandbox.js";

// Toolchain profiles (ADR 0075), against the real images behind the real
// proxy, on an internal network with no route anywhere else.
//
// api.example.test is allowed but doesn't exist, so the proxy answers 502. A
// client only sees that 502 after accepting the proxy's certificate, so "502"
// means "this toolchain trusts the run's CA and uses the proxy", with no
// internet needed. The same holds for registry.npmjs.org here: allowed,
// read-only, and unreachable, so a GET gets 502 while a PUT is refused (403)
// before anything leaves the proxy.

const LABEL = `${DOCKER_LABEL_PREFIX}.test=sandbox-profiles`;
const work = mkdtempSync(join(tmpdir(), "shakedown-profiles-"));
const caFile = join(work, "proxy-ca.pem");
let network: string;
let proxy: string;
const refs: Record<string, string> = {};

async function docker(...args: string[]): Promise<string> {
  const result = await runDocker(args, { timeoutMs: 120_000 });
  if (result.exitCode !== 0) throw new Error(`docker ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function inSandbox(image: string, script: string): Promise<string> {
  const id = await docker(
    "create",
    "--label",
    LABEL,
    "--network",
    network,
    image,
    "sh",
    "-c",
    script,
  );
  try {
    await docker("cp", caFile, `${id}:${SANDBOX_CA_CERT_PATH}`);
    const result = await runDocker(["start", "--attach", id], { timeoutMs: 120_000 });
    return `${result.stdout}${result.stderr}`;
  } finally {
    await runDocker(["rm", "--force", id]);
  }
}

beforeAll(async () => {
  const [proxyImage, node, python, go] = await Promise.all([
    ensureImage(PROXY_IMAGE),
    ensureImage(SANDBOX_IMAGE),
    ensureImage(PYTHON_SANDBOX_IMAGE),
    ensureImage(GO_SANDBOX_IMAGE),
  ]);
  Object.assign(refs, { node: node.ref, python: python.ref, go: go.ref });
  network = await docker(
    "network",
    "create",
    "--internal",
    "--label",
    LABEL,
    `shakedown-profiles-${process.pid}-${Date.now()}`,
  );
  const config = ProxyConfigSchema.parse({
    allow: [
      { host: "api.example.test", category: "target" },
      { host: "registry.npmjs.org", category: "other", methods: ["GET", "HEAD", "OPTIONS"] },
    ],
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
  const deadline = Date.now() + 30_000;
  while (!(await runDocker(["logs", proxy])).stdout.includes(PROXY_READY_LINE)) {
    if (Date.now() > deadline) throw new Error("proxy not ready");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await docker("cp", `${proxy}:${PROXY_CA_CERT_PATH}`, caFile);
}, 1_200_000);

afterAll(async () => {
  if (proxy) await runDocker(["rm", "--force", proxy]);
  if (network) await runDocker(["network", "rm", network]);
  rmSync(work, { recursive: true, force: true });
});

describe("toolchain profiles (real images, behind the real proxy)", { timeout: 120_000 }, () => {
  it("builds python and go on the current base, which they name in their label", async () => {
    const base = imageRef(SANDBOX_IMAGE);
    for (const ref of [refs.node, refs.python, refs.go]) {
      const label = await docker(
        "image",
        "inspect",
        "--format",
        `{{index .Config.Labels "${SANDBOX_BASE_LABEL}"}}`,
        ref ?? "",
      );
      expect(label, ref).toBe(base);
    }
    // A profile's tag changes with the base's, so a new base rebuilds it.
    expect(imageRef(PYTHON_SANDBOX_IMAGE)).not.toBe(
      imageRef({ ...PYTHON_SANDBOX_IMAGE, base: { ...SANDBOX_IMAGE, files: ["Dockerfile"] } }),
    );
  });

  it("python: Python, pip and uv trust the proxy's CA, as the unprivileged user", async () => {
    const out = await inSandbox(
      refs.python ?? "",
      [
        "id -un",
        "python3 -c \"import urllib.request, urllib.error\ntry: urllib.request.urlopen('https://api.example.test/v1')\nexcept urllib.error.HTTPError as e: print('python', e.code)\"",
        "pip download -vvv --retries 0 --no-deps --dest /tmp/p --index-url https://api.example.test/simple x 2>&1 | grep -q '/simple/x/ HTTP/1.1\" 502' && echo 'pip 502' || echo 'pip failed'",
        "echo x | UV_HTTP_RETRIES=0 uv pip compile - --index-url https://api.example.test/simple 2>&1 | grep -q '502 Bad Gateway' && echo 'uv 502' || echo 'uv failed'",
      ].join("\n"),
    );
    expect(out).toContain("node\n");
    expect(out).toContain("python 502");
    expect(out).toContain("pip 502");
    expect(out).toContain("uv 502");
    expect(out).not.toMatch(/deprecated|certificate verify failed/i);
  });

  it("go: module downloads go through the proxy and trust its CA", async () => {
    const out = await inSandbox(
      refs.go ?? "",
      [
        "mkdir -p ~/m && cd ~/m && go mod init example.test/m >/dev/null 2>&1",
        "GOPROXY=https://api.example.test GOSUMDB=off go get example.test/missing@v1.0.0 2>&1 | grep -q '502 Bad Gateway' && echo 'go 502' || echo 'go failed'",
        "go env GOTOOLCHAIN",
      ].join("\n"),
    );
    expect(out).toContain("go 502");
    expect(out).toContain("local");
  });

  it("refuses a PUT to a read-only registry before it leaves the proxy, and lets a GET through", async () => {
    const out = await inSandbox(
      refs.node ?? "",
      [
        "curl -s -o /tmp/put -w 'put %{http_code}\\n' -X PUT --data '{}' https://registry.npmjs.org/some-package",
        "cat /tmp/put",
        "curl -s -o /dev/null -w 'get %{http_code}\\n' https://registry.npmjs.org/some-package",
      ].join("\n"),
    );
    expect(out).toContain("put 403");
    expect(out).toContain("PUT is not allowed for registry.npmjs.org");
    expect(out).toContain("get 502");
  });
});

describe("custom images (ADR 0075)", () => {
  const custom = (dockerfile: string) => {
    const dir = join(work, `custom-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir);
    writeFileSync(join(dir, "Dockerfile"), dockerfile);
    writeFileSync(join(dir, "tool.txt"), "a file the build copies\n");
    return customSandboxImage(join(dir, "Dockerfile"));
  };

  it("builds one FROM the base, with its folder as the context", async () => {
    const spec = custom(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Dockerfile lines, not a template
      "ARG SHAKEDOWN_BASE\nFROM ${SHAKEDOWN_BASE}\nCOPY tool.txt /opt/tool.txt\n",
    );
    expect([...spec.files].sort()).toEqual(["Dockerfile", "tool.txt"]);
    const { ref } = await ensureImage(spec);
    const out = await docker(
      "run",
      "--rm",
      "--label",
      LABEL,
      ref,
      "sh",
      "-c",
      "cat /opt/tool.txt; id -un",
    );
    expect(out).toBe("a file the build copies\nnode");
    await runDocker(["image", "rm", ref]);
  }, 300_000);

  it("refuses one built on anything else: it would lack the proxy settings and CA trust", async () => {
    const spec = custom(`FROM ${imageRef(PROXY_IMAGE)}\nCOPY tool.txt /opt/tool.txt\n`);
    const error = await ensureImage(spec).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ShakedownError);
    expect((error as ShakedownError).code).toBe("INVALID_CONFIG");
    expect((error as ShakedownError).message).toContain("isn't built on Shakedown's sandbox image");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile line, not a template
    expect((error as ShakedownError).hint).toContain("FROM ${SHAKEDOWN_BASE}");
    await runDocker(["image", "rm", imageRef(spec)]);
  }, 300_000);
});

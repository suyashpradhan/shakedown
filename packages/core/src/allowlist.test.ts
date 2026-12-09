import { ShakedownConfigSchema } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import { Allowlist, canonicalHost, parseAllowHost } from "./allowlist.js";
import { allowFor } from "./orchestrator.js";
import type { Task } from "./tasks.js";

// A task as allowFor reads it: its target URLs and hosts.
function task(target: Record<string, string>, hosts: string[] = [], toolchain?: string): Task {
  return { manifest: { id: "t", target, hosts, toolchain } } as unknown as Task;
}

const openrouter = { provider: "openrouter" as const, id: "a/b" };
const ollama = { provider: "ollama" as const, id: "qwen3-coder", price: "free" as const };

describe("canonicalHost", () => {
  it.each([
    ["localhost", "localhost"],
    ["LOCALHOST", "localhost"],
    ["app.localhost", "localhost"],
    ["127.0.0.1", "localhost"],
    ["127.1.2.3", "localhost"],
    ["::1", "localhost"],
    ["[::1]", "localhost"],
    ["api.example.com", "api.example.com"],
    ["host.docker.internal", "host.docker.internal"],
    ["128.0.0.1", "128.0.0.1"],
  ])("%s is %s", (host, expected) => {
    expect(canonicalHost(host)).toBe(expected);
  });
});

describe("parseAllowHost", () => {
  it("splits a port off, and leaves a bare host on 80 and 443", () => {
    expect(parseAllowHost("localhost:3000")).toEqual({ host: "localhost", port: 3000 });
    expect(parseAllowHost("api.example.com")).toEqual({ host: "api.example.com", port: undefined });
  });
});

describe("Allowlist", () => {
  it("lists a host on 80 and 443 without ports, and adds any other port to those two", () => {
    const allow = new Allowlist();
    allow.add("api.example.com", "target", undefined, "x");
    allow.add("api.example.com", "target", 443, "x");
    allow.add("gateway.example.com", "llm", 8443, "x");
    expect(allow.entries()).toEqual([
      { host: "api.example.com", category: "target" },
      { host: "gateway.example.com", category: "llm", ports: [80, 443, 8443] },
    ]);
  });

  it("gives this machine only the ports named, never 80 or 443, under one name", () => {
    const allow = new Allowlist();
    allow.add("localhost", "llm", 11434, "x");
    allow.add("127.0.0.1", "other", 3000, "x");
    allow.add("::1", "other", 3000, "x");
    expect(allow.entries()).toEqual([{ host: "localhost", category: "llm", ports: [3000, 11434] }]);
  });

  it.each([
    [undefined, "is on this machine: the sandbox reaches it only on a port of 1024 or above"],
    [80, "is on this machine at port 80: the sandbox reaches it only on a port of 1024 or above"],
    [1023, "at port 1023"],
  ])("refuses this machine on port %s", (port, message) => {
    expect(() => new Allowlist().add("localhost", "other", port, "entry")).toThrow(message);
  });

  it("allows this machine from port 1024", () => {
    const allow = new Allowlist();
    allow.add("localhost", "other", 1024, "x");
    expect(allow.entries()).toEqual([{ host: "localhost", category: "other", ports: [1024] }]);
  });

  it("reads a URL's implied port", () => {
    const allow = new Allowlist();
    allow.addUrl("http://plain.example.com/a", "target", "x");
    allow.addUrl("http://localhost:3000/docs", "target", "x");
    expect(allow.entries()).toEqual([
      { host: "plain.example.com", category: "target" },
      { host: "localhost", category: "target", ports: [3000] },
    ]);
  });
});

describe("allowFor", () => {
  const config = (allowHosts: string[] = []) =>
    ShakedownConfigSchema.parse({ models: [openrouter], allowHosts });

  it("allows the model, the task's URLs and hosts, and allowHosts", () => {
    const allow = allowFor(
      task({ docsUrl: "https://docs.example.com/start" }, ["api.example.com"]),
      openrouter,
      config(["files.example.com", "localhost:3000"]),
    );
    expect(allow.entries()).toEqual([
      { host: "openrouter.ai", category: "llm" },
      { host: "docs.example.com", category: "target" },
      { host: "api.example.com", category: "target" },
      { host: "files.example.com", category: "other" },
      { host: "localhost", category: "other", ports: [3000] },
      // The node profile's registry (ADR 0075).
      { host: "registry.npmjs.org", category: "other" },
    ]);
  });

  it("reaches a local model on its own port", () => {
    expect(allowFor(task({}), ollama, config()).entries()).toEqual([
      { host: "localhost", category: "llm", ports: [11434] },
      { host: "registry.npmjs.org", category: "other" },
    ]);
  });

  it("reaches docs served on this machine at the port in their URL", () => {
    const allow = allowFor(task({ docsUrl: "http://localhost:4000/docs" }), openrouter, config());
    expect(allow.entries()).toContainEqual({
      host: "localhost",
      category: "target",
      ports: [4000],
    });
  });

  it("leaves a task's localhost host to allowHosts, which names its port", () => {
    const allow = allowFor(task({}, ["localhost", "127.0.0.1"]), openrouter, config());
    expect(allow.entries().map((e) => e.host)).toEqual(["openrouter.ai", "registry.npmjs.org"]);
  });

  it("allows the task's toolchain registry: the task's own, else the config's", () => {
    const hosts = (toolchain: string | undefined, profile?: string) =>
      allowFor(
        task({}, [], toolchain),
        openrouter,
        ShakedownConfigSchema.parse({
          models: [openrouter],
          ...(profile === undefined
            ? {}
            : { sandbox: { profile, dockerfile: "sandbox/Dockerfile" } }),
        }),
      )
        .entries()
        .map((e) => e.host)
        .slice(1);
    expect(hosts(undefined)).toEqual(["registry.npmjs.org"]);
    expect(hosts("python")).toEqual(["pypi.org", "files.pythonhosted.org"]);
    expect(hosts(undefined, "go")).toEqual(["proxy.golang.org", "sum.golang.org"]);
    expect(hosts("node", "go")).toEqual(["registry.npmjs.org"]);
    // A custom image adds no registry: the config's allowHosts says what it needs.
    expect(hosts(undefined, "custom")).toEqual([]);
  });

  it("refuses docs on this machine without a port the sandbox can tunnel", () => {
    expect(() =>
      allowFor(task({ docsUrl: "http://localhost/docs" }), openrouter, config()),
    ).toThrow(/task t's http:\/\/localhost\/docs is on this machine at port 80/);
  });
});

describe("allowHosts in the config", () => {
  const parse = (allowHosts: string[]) =>
    ShakedownConfigSchema.safeParse({ models: [openrouter], allowHosts });

  it.each([
    ["api.example.com"],
    ["localhost:3000"],
    ["127.0.0.1:8080"],
    ["gateway.example.com:8443"],
  ])("accepts %s", (entry) => {
    expect(parse([entry]).success).toBe(true);
  });

  it.each([
    ["localhost", "this machine needs its port"],
    ["localhost:80", "this machine needs its port"],
    ["127.0.0.1:443", "this machine needs its port"],
    ["api.example.com:70000", "a port is 1 to 65535"],
    ["api.example.com:0", "a port is 1 to 65535"],
    ["https://api.example.com", "expected a lowercase hostname"],
    ["API.example.com", "expected a lowercase hostname"],
  ])("refuses %s", (entry, message) => {
    const result = parse([entry]);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain(message);
  });
});

import { describe, expect, it } from "vitest";
import { Allowlist } from "./allowlist.js";
import { hostMethods, proxyAllowEntries } from "./orchestrator.js";
import { Secret } from "./secrets.js";

const key = (name: string, hosts: string[], methods: "any" | ("GET" | "HEAD" | "POST")[]) => ({
  secret: new Secret(name, `${name.toLowerCase()}_value_0001`),
  hosts,
  methods,
});

describe("hostMethods (ADR 0069)", () => {
  it("limits each read-only key's hosts, and leaves hosts no key names alone", () => {
    const methods = hostMethods([
      key("OPENROUTER_API_KEY", ["openrouter.ai"], "any"),
      key("PROD_API_KEY", ["api.example.com"], ["GET", "HEAD"]),
    ]);
    expect(methods.get("api.example.com")).toEqual(["GET", "HEAD"]);
    expect(methods.has("openrouter.ai")).toBe(false);
    expect(methods.has("docs.example.com")).toBe(false);
  });

  it("gives a host two keys name what either allows", () => {
    const methods = hostMethods([
      key("READ_KEY", ["api.example.com"], ["GET"]),
      key("SEARCH_KEY", ["api.example.com"], ["POST"]),
    ]);
    expect(methods.get("api.example.com")).toEqual(["GET", "POST"]);
  });

  it('honours an explicit "any" from one key, since writes are a deliberate choice', () => {
    const methods = hostMethods([
      key("READ_KEY", ["api.example.com"], ["GET"]),
      key("ADMIN_KEY", ["api.example.com"], "any"),
    ]);
    expect(methods.has("api.example.com")).toBe(false);
  });
});

describe("proxyAllowEntries: package registries only read (ADR 0075)", () => {
  const allow = () => {
    const list = new Allowlist();
    list.add("openrouter.ai", "llm", undefined, "model");
    list.add("api.example.com", "target", undefined, "task");
    for (const host of ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org"]) {
      list.add(host, "other", undefined, "registry");
    }
    list.add("proxy.golang.org", "target", undefined, "a task's hosts");
    return list;
  };

  it("limits every registry to reads, however it was allowed, and leaves other hosts alone", () => {
    const entries = proxyAllowEntries(allow(), []);
    const methods = Object.fromEntries(entries.map((e) => [e.host, e.methods]));
    for (const registry of [
      "registry.npmjs.org",
      "pypi.org",
      "files.pythonhosted.org",
      "proxy.golang.org",
    ]) {
      expect(methods[registry], registry).toEqual(["GET", "HEAD", "OPTIONS"]);
    }
    expect(methods["api.example.com"]).toBeUndefined();
    expect(methods["openrouter.ai"]).toBeUndefined();
  });

  it('keeps a registry read-only even when a key says "any": publishing is never allowed', () => {
    const entries = proxyAllowEntries(allow(), [
      key("NPM_TOKEN", ["registry.npmjs.org"], "any"),
      key("PROD_API_KEY", ["api.example.com"], ["GET"]),
    ]);
    const methods = Object.fromEntries(entries.map((e) => [e.host, e.methods]));
    expect(methods["registry.npmjs.org"]).toEqual(["GET", "HEAD", "OPTIONS"]);
    expect(methods["api.example.com"]).toEqual(["GET"]);
  });
});

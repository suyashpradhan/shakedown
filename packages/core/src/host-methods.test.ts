import { describe, expect, it } from "vitest";
import { hostMethods } from "./orchestrator.js";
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
      key("ZLURI_API_KEY", ["api-ext.zluri.com"], ["GET", "HEAD"]),
    ]);
    expect(methods.get("api-ext.zluri.com")).toEqual(["GET", "HEAD"]);
    expect(methods.has("openrouter.ai")).toBe(false);
    expect(methods.has("docs.zluri.com")).toBe(false);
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

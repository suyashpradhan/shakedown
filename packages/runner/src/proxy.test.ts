import { describe, expect, it } from "vitest";
import { makePlaceholder, ProxyConfigSchema, servedPath, servedRoute } from "./proxy.js";

describe("makePlaceholder", () => {
  it.each([
    ["sk_test_51AbCdEf", "sk_test_"],
    ["sk-or-v1-abc123", "sk-or-"],
    ["rk_test_xyz", "rk_test_"],
    ["0123456789abcdef", ""],
  ])("keeps the key-type prefix of %s", (value, prefix) => {
    const placeholder = makePlaceholder(value);
    expect(placeholder.startsWith(`${prefix}shakedownPlaceholder`)).toBe(true);
    expect(placeholder).not.toContain(value);
  });

  it("is different every time, so each run's placeholders are its own", () => {
    expect(makePlaceholder("sk_test_x")).not.toBe(makePlaceholder("sk_test_x"));
  });
});

describe("ProxyConfigSchema", () => {
  const valid = {
    allow: [{ host: "api.stripe.com", category: "target" }],
    secrets: [
      {
        name: "STRIPE_SECRET_KEY",
        placeholder: "sk_test_shakedown_placeholder_0123",
        value: "sk_test_fake",
        hosts: ["api.stripe.com"],
      },
    ],
  };

  it("accepts a config and fills defaults", () => {
    expect(ProxyConfigSchema.parse(valid)).toMatchObject({
      bodyPreviewBytes: 65536,
      recordPath: "/records/http.jsonl",
    });
  });

  it("limits a host to listed methods, in upper case only", () => {
    const allow = [{ host: "api.stripe.com", category: "target", methods: ["GET", "HEAD"] }];
    expect(ProxyConfigSchema.parse({ ...valid, allow }).allow[0]?.methods).toEqual(["GET", "HEAD"]);
    const lower = [{ ...allow[0], methods: ["get"] }];
    expect(ProxyConfigSchema.safeParse({ ...valid, allow: lower }).success).toBe(false);
    const none = [{ ...allow[0], methods: [] }];
    expect(ProxyConfigSchema.safeParse({ ...valid, allow: none }).success).toBe(false);
  });

  it("rejects a key scoped to a host the proxy doesn't allow", () => {
    const secrets = [{ ...valid.secrets[0], hosts: ["api.example.com"] }];
    const result = ProxyConfigSchema.safeParse({ ...valid, secrets });
    expect(result.error?.issues[0]?.message).toContain("not in allow");
  });

  it("rejects a placeholder that overlaps the real value", () => {
    const secrets = [{ ...valid.secrets[0], placeholder: "sk_test_fake_and_more_text" }];
    expect(ProxyConfigSchema.safeParse({ ...valid, secrets }).success).toBe(false);
  });

  it("requires at least one allowed host: a proxy that allows nothing is a mistake", () => {
    expect(ProxyConfigSchema.safeParse({ ...valid, allow: [], secrets: [] }).success).toBe(false);
  });

  const page = {
    host: "api.stripe.com",
    path: "/docs/quickstart",
    contentType: "text/markdown",
    body: "# Quickstart\n",
    label: "fix",
  };

  it("serves nothing by default, and refuses a page on a host it doesn't allow", () => {
    expect(ProxyConfigSchema.parse(valid).serve).toEqual([]);
    const result = ProxyConfigSchema.safeParse({
      ...valid,
      serve: [{ ...page, host: "docs.example.com" }],
    });
    expect(result.error?.issues[0]?.message).toContain("could never be requested");
  });

  it("refuses the same page twice, however its path is written", () => {
    const result = ProxyConfigSchema.safeParse({
      ...valid,
      serve: [page, { ...page, path: "/docs/quickstart/", label: "baseline" }],
    });
    expect(result.error?.issues[0]?.message).toBe("api.stripe.com/docs/quickstart is served twice");
  });
});

describe("servedRoute", () => {
  it("matches the way the proxy does: no query, fragment, escapes or trailing slash", () => {
    expect(servedRoute("https://Docs.Example.com/en/docs/%71uickstart/?lang=node#step-2")).toEqual({
      host: "docs.example.com",
      path: "/en/docs/quickstart",
    });
    expect(servedRoute("https://docs.example.com/")).toEqual({
      host: "docs.example.com",
      path: "/",
    });
    expect(servedPath("/bad%escape")).toBe("/bad%escape");
  });
});

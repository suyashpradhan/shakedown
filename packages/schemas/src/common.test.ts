import { describe, expect, it } from "vitest";
import {
  HostnameSchema,
  HttpMethodSchema,
  RecordedHttpMethodSchema,
  RegexSourceSchema,
  SCHEMA_VERSION,
  SlugSchema,
  TimestampSchema,
  WorkspacePathSchema,
} from "./index.js";

describe("SCHEMA_VERSION", () => {
  it("is a positive integer, so readers can compare versions numerically", () => {
    expect(Number.isInteger(SCHEMA_VERSION)).toBe(true);
    expect(SCHEMA_VERSION).toBeGreaterThan(0);
  });
});

describe("SlugSchema", () => {
  it.each(["send-email", "v2", "a"])("accepts %s", (slug) => {
    expect(SlugSchema.safeParse(slug).success).toBe(true);
  });

  it.each(["Send-Email", "send_email", "-lead", "trail-", "double--hyphen", "", "a b"])(
    "rejects %j",
    (slug) => {
      expect(SlugSchema.safeParse(slug).success).toBe(false);
    },
  );
});

describe("WorkspacePathSchema", () => {
  it.each(["index.ts", "src/app.ts", "./out/result.json", "a..b/file"])("accepts %s", (path) => {
    expect(WorkspacePathSchema.safeParse(path).success).toBe(true);
  });

  // A check must never read outside the agent's workspace.
  it.each(["/etc/passwd", "C:\\Windows", "../secrets", "src/../../etc", "src\\..\\x", ""])(
    "rejects %j",
    (path) => {
      expect(WorkspacePathSchema.safeParse(path).success).toBe(false);
    },
  );
});

describe("HostnameSchema", () => {
  it.each(["api.stripe.com", "localhost", "api.open-meteo.com"])("accepts %s", (host) => {
    expect(HostnameSchema.safeParse(host).success).toBe(true);
  });

  it.each(["https://api.stripe.com", "api.stripe.com:443", "api.stripe.com/v1", "API.STRIPE.COM"])(
    "rejects %s",
    (host) => {
      expect(HostnameSchema.safeParse(host).success).toBe(false);
    },
  );
});

describe("RegexSourceSchema", () => {
  it("accepts a pattern that compiles", () => {
    expect(RegexSourceSchema.safeParse("^/v1/charges(\\?.*)?$").success).toBe(true);
  });

  it("rejects a pattern that doesn't compile, at load time rather than mid-run", () => {
    const result = RegexSourceSchema.safeParse("([unclosed");
    expect(result.error?.issues[0]?.message).toBe("is not a valid regular expression");
  });
});

describe("TimestampSchema", () => {
  it("accepts a UTC ISO timestamp", () => {
    expect(TimestampSchema.safeParse("2026-12-03T14:00:00.000Z").success).toBe(true);
  });

  it.each(["2026-12-03", "yesterday", "2026-13-03T00:00:00Z"])("rejects %s", (value) => {
    expect(TimestampSchema.safeParse(value).success).toBe(false);
  });
});

describe("HttpMethodSchema and RecordedHttpMethodSchema", () => {
  it("holds task authors to uppercase, a likely typo otherwise", () => {
    expect(HttpMethodSchema.safeParse("POST").success).toBe(true);
    expect(HttpMethodSchema.safeParse("post").success).toBe(false);
  });

  it("accepts any method an agent can send, since agents choose them", () => {
    for (const method of ["GET", "M-SEARCH", "PROPFIND", "X_CUSTOM.1", "TCP"]) {
      expect(RecordedHttpMethodSchema.safeParse(method).success).toBe(true);
    }
    for (const method of ["", "GET /", "GE\nT"]) {
      expect(RecordedHttpMethodSchema.safeParse(method).success).toBe(false);
    }
  });
});

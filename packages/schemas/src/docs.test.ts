import { describe, expect, it } from "vitest";
import { HttpUrlSchema, PageMapSchema } from "./index.js";

const page = {
  url: "https://acme.test/docs/a",
  title: "A",
  format: "html",
  markdown: "# A",
  hash: "a".repeat(64),
};

const map = {
  schemaVersion: 1,
  startUrl: "https://acme.test/docs",
  readAt: "2026-12-04T10:00:00.000Z",
  discovery: "sitemap",
  pages: [page],
  skipped: [{ url: "https://acme.test/docs/b", reason: "HTTP 404" }],
  truncated: false,
};

describe("PageMapSchema", () => {
  it("accepts a page map", () => {
    expect(PageMapSchema.parse(map)).toEqual(map);
  });

  it("rejects unknown fields and formats", () => {
    expect(PageMapSchema.safeParse({ ...map, extra: 1 }).success).toBe(false);
    expect(PageMapSchema.safeParse({ ...map, pages: [{ ...page, format: "pdf" }] }).success).toBe(
      false,
    );
  });
});

describe("HttpUrlSchema", () => {
  it.each([
    ["https://acme.test/docs", true],
    ["http://127.0.0.1:8080/", true],
    ["ftp://acme.test/", false],
    ["javascript:alert(1)", false],
    ["acme.test/docs", false],
  ])("%s → %s", (url, ok) => {
    expect(HttpUrlSchema.safeParse(url).success).toBe(ok);
  });
});

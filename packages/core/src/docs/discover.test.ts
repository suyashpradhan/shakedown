import { describe, expect, it } from "vitest";
import {
  absolute,
  extractLinks,
  findSpecUrls,
  looksLikePage,
  looksLikeSpec,
  parseLlmsTxt,
  parseSitemap,
} from "./discover.js";

describe("parseLlmsTxt", () => {
  it("returns every link with its title, resolved against the file", () => {
    const text = [
      "# Acme",
      "",
      "> Acme sends email.",
      "",
      "See the [quickstart](/docs/quickstart.md#install) first.",
      "",
      "## Docs",
      "",
      "- [API keys](https://acme.test/docs/keys.md): create one",
      '- [Domains](domains.md "with a title")',
      "- [Everything](/docs/llms-full.txt)",
      "- [Elsewhere](/blog/llms.txt)",
    ].join("\n");
    expect(parseLlmsTxt(text, "https://acme.test/docs/llms.txt")).toEqual([
      { url: "https://acme.test/docs/quickstart.md", title: "quickstart" },
      { url: "https://acme.test/docs/keys.md", title: "API keys" },
      { url: "https://acme.test/docs/domains.md", title: "Domains" },
    ]);
  });

  it("skips links that aren't http(s)", () => {
    expect(
      parseLlmsTxt("[mail](mailto:a@b.test) [x](javascript:alert(1))", "https://a.test/"),
    ).toEqual([]);
  });
});

describe("parseSitemap", () => {
  it("returns the pages of a urlset, decoding entities", () => {
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://a.test/docs/a</loc></url>
      <url><loc> https://a.test/docs/b?x=1&amp;y=2 </loc></url></urlset>`;
    expect(parseSitemap(xml, "https://a.test/sitemap.xml")).toEqual({
      pages: ["https://a.test/docs/a", "https://a.test/docs/b?x=1&y=2"],
      sitemaps: [],
    });
  });

  it("returns the child sitemaps of a sitemap index", () => {
    const xml = `<sitemapindex><sitemap><loc>https://a.test/s1.xml</loc></sitemap></sitemapindex>`;
    expect(parseSitemap(xml, "https://a.test/sitemap.xml")).toEqual({
      pages: [],
      sitemaps: ["https://a.test/s1.xml"],
    });
  });
});

describe("extractLinks", () => {
  it("returns absolute links without fragments, skipping non-http ones", () => {
    const html = `<a href="/docs/a#top">a</a><a href="b">b</a><a href="mailto:x@y.test">m</a><a>none</a>`;
    expect(extractLinks(html, "https://a.test/docs/")).toEqual([
      { url: "https://a.test/docs/a" },
      { url: "https://a.test/docs/b" },
    ]);
  });
});

describe("looksLikePage and absolute", () => {
  it("rejects assets", () => {
    expect(looksLikePage("https://a.test/docs/logo.png")).toBe(false);
    expect(looksLikePage("https://a.test/docs/guide.pdf")).toBe(false);
    expect(looksLikePage("https://a.test/docs/guide")).toBe(true);
    expect(looksLikePage("https://a.test/docs/guide.md")).toBe(true);
  });

  it("drops fragments and refuses junk", () => {
    expect(absolute("../x#y", "https://a.test/docs/z/")).toBe("https://a.test/docs/x");
    expect(absolute("http://[bad", "https://a.test/")).toBeUndefined();
    expect(absolute("", "https://a.test/")).toBeUndefined();
  });
});

describe("looksLikeSpec", () => {
  it("matches OpenAPI and Swagger file names, JSON or YAML, in any folder", () => {
    for (const path of [
      "/openapi.json",
      "/geo/v1/openapi.yaml",
      "/swagger.yml",
      "/api/openapi-v3.json",
      "/Swagger.JSON",
    ]) {
      expect(looksLikeSpec(`https://a.test${path}`), path).toBe(true);
    }
  });

  it("doesn't match other files, or a spec name in the query", () => {
    for (const path of [
      "/data.json",
      "/openapi",
      "/docs/openapi.html",
      "/myopenapi.json",
      "/x?f=openapi.json",
    ]) {
      expect(looksLikeSpec(`https://a.test${path}`), path).toBe(false);
    }
  });
});

describe("findSpecUrls", () => {
  it("finds specs in links, data attributes and inline scripts, absolute and unique", () => {
    const html = `
      <a href="/files/swagger.yaml">Spec</a>
      <div data-openapi-url="https://api.forlab.test/geo/v1/openapi.json"></div>
      <redoc spec-url='openapi.yml'></redoc>
      <script>Scalar.createApiReference("#app", { "url": "/openapi.json", "theme": "x.json" })</script>
      <script>load("/openapi.json")</script>`;
    expect(findSpecUrls(html, "https://docs.test/docs/ref")).toEqual([
      "https://docs.test/files/swagger.yaml",
      "https://api.forlab.test/geo/v1/openapi.json",
      "https://docs.test/docs/openapi.yml",
      "https://docs.test/openapi.json",
    ]);
  });

  it("ignores other JSON files", () => {
    const html = `<link rel="manifest" href="/manifest.json"><script src="/data.json"></script>`;
    expect(findSpecUrls(html, "https://docs.test/")).toEqual([]);
  });
});

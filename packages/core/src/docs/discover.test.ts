import { describe, expect, it } from "vitest";
import { absolute, extractLinks, looksLikePage, parseLlmsTxt, parseSitemap } from "./discover.js";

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

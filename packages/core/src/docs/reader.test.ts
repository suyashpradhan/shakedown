import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PageMapSchema, ShakedownError } from "@shakedownhq/schemas";
import { afterEach, describe, expect, it } from "vitest";
import { DocsScope, isOtherVersion, NARROW_READ_PAGES, narrowRead, readDocs } from "./reader.js";

// The reader against small fake docs sites on 127.0.0.1: real HTTP, real
// redirects, real timeouts. Each test describes its site as a route table.

interface Route {
  status?: number;
  type?: string;
  body?: string;
  headers?: Record<string, string>;
  delayMs?: number;
}

interface Site {
  origin: string;
  /** Paths requested, in order. */
  hits: string[];
  headers: IncomingHttpHeaders[];
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

async function site(routes: Record<string, Route | ((origin: string) => Route)>): Promise<Site> {
  const hits: string[] = [];
  const headers: IncomingHttpHeaders[] = [];
  let origin = "";
  const server = createServer((request, response) => {
    const path = request.url ?? "/";
    hits.push(path);
    headers.push(request.headers);
    const entry = routes[path];
    const route: Route = (typeof entry === "function" ? entry(origin) : entry) ?? {
      status: 404,
      type: "text/html",
      body: "<h1>Not found</h1>",
    };
    const send = () => {
      response.writeHead(route.status ?? 200, {
        "content-type": route.type ?? "text/html; charset=utf-8",
        ...route.headers,
      });
      response.end(route.body ?? "");
    };
    if (route.delayMs) setTimeout(send, route.delayMs);
    else send();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, hits, headers };
}

const md = (text: string): Route => ({ type: "text/markdown; charset=utf-8", body: text });
const html = (main: string, extra = ""): Route => ({
  body: `<html><head><title>T</title></head><body><nav>${extra}</nav><main>${main}</main></body></html>`,
});
const redirect = (location: string, status = 301): Route => ({ status, headers: { location } });

async function failure(promise: Promise<unknown>): Promise<ShakedownError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ShakedownError);
  return error as ShakedownError;
}

describe("readDocs", () => {
  describe("with an llms.txt", () => {
    it("reads the llms.txt itself, then the listed pages in order, as markdown, only inside the start URL", async () => {
      const s = await site({
        "/docs/llms.txt": {
          type: "text/plain",
          body: "# Acme\n\n- [Keys](/docs/keys.md): make one\n- [Send](/docs/send.md)\n- [Pricing](/pricing.md)\n- [Blog](https://elsewhere.test/a.md)",
        },
        "/docs/keys.md": md("# API keys\n\nCreate a key in the dashboard."),
        "/docs/send.md": md("Send with `POST /emails`."),
      });
      const map = await readDocs(`${s.origin}/docs`, {
        now: () => new Date("2026-12-04T10:00:00Z"),
      });

      expect(map).toEqual({
        schemaVersion: 1,
        startUrl: `${s.origin}/docs`,
        readAt: "2026-12-04T10:00:00.000Z",
        discovery: "llms.txt",
        pages: [
          // Written for models: a page too, first, titled by its heading.
          expect.objectContaining({
            url: `${s.origin}/docs/llms.txt`,
            title: "Acme",
            format: "markdown",
          }),
          {
            url: `${s.origin}/docs/keys.md`,
            title: "API keys",
            format: "markdown",
            markdown: "# API keys\n\nCreate a key in the dashboard.",
            hash: expect.stringMatching(/^[a-f0-9]{64}$/),
          },
          // No heading in the page: the llms.txt link text is the title.
          expect.objectContaining({ url: `${s.origin}/docs/send.md`, title: "Send" }),
        ],
        skipped: [],
        truncated: false,
      });
      expect(() => PageMapSchema.parse(map)).not.toThrow();
      expect(s.hits).not.toContain("/pricing.md");
      expect(s.hits).not.toContain("/docs");
    });

    it("falls back to the root llms.txt, filtered to the docs", async () => {
      const s = await site({
        "/llms.txt": { type: "text/plain", body: "- [A](/docs/a.md)\n- [B](/blog/b.md)" },
        "/docs/a.md": md("# A"),
      });
      const map = await readDocs(`${s.origin}/docs/`);
      expect(map.pages.map((p) => p.url)).toEqual([
        `${s.origin}/llms.txt`,
        `${s.origin}/docs/a.md`,
      ]);
      expect(map.pages[0]?.title).toBe("llms.txt"); // no heading in it
    });

    it("reads an llms.txt that lists nothing in scope, then finds the pages another way", async () => {
      const s = await site({
        "/llms.txt": {
          type: "text/plain",
          body: "# Acme\n\nThe API is at api.acme.test. Keys: Bearer.",
        },
        "/docs": html("<h1>Home</h1><p>Hello</p>", '<a href="/docs/a">A</a>'),
        "/docs/a": html("<h1>A</h1><p>Page A</p>"),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.discovery).toBe("links");
      expect(map.pages.map((p) => p.url)).toEqual([
        `${s.origin}/llms.txt`,
        `${s.origin}/docs`,
        `${s.origin}/docs/a`,
      ]);
    });

    it("counts the llms.txt against the page limit", async () => {
      const s = await site({
        "/docs/llms.txt": { type: "text/plain", body: "- [A](/docs/a.md)\n- [B](/docs/b.md)" },
        "/docs/a.md": md("# A"),
        "/docs/b.md": md("# B"),
      });
      const map = await readDocs(`${s.origin}/docs`, { maxPages: 2 });
      expect(map.pages.map((p) => p.title)).toEqual(["llms.txt", "A"]);
      expect(map.truncated).toBe(true);
    });

    it("leaves out an llms.txt that robots.txt disallows, with the reason", async () => {
      const s = await site({
        "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /docs/llms.txt" },
        "/docs/llms.txt": { type: "text/plain", body: "- [A](/docs/a.md)" },
        "/docs/a.md": md("# A"),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.pages.map((p) => p.url)).toEqual([`${s.origin}/docs/a.md`]);
      expect(map.skipped).toEqual([
        { url: `${s.origin}/docs/llms.txt`, reason: "disallowed by robots.txt" },
      ]);
    });
  });

  describe("with an OpenAPI document", () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Storm API", version: "2" },
      servers: [{ url: "/v1" }],
      paths: {
        "/storms": { get: { summary: "List storms", responses: { "200": { description: "OK" } } } },
      },
    });

    it("reads a spec the llms.txt links outside the docs path, on the same site, as a page", async () => {
      const s = await site({
        "/llms.txt": {
          type: "text/plain",
          body: "# Storm\n\n- [Spec](/api/openapi.json)\n- [Docs](/docs)",
        },
        "/api/openapi.json": { type: "application/json", body: spec },
        "/docs": html("<h1>Docs</h1><p>Use the API.</p>"),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.discovery).toBe("llms.txt");
      const page = map.pages.find((p) => p.url === `${s.origin}/api/openapi.json`);
      expect(page).toMatchObject({ title: "Storm API", format: "openapi" });
      expect(page?.markdown).toContain("## GET /storms");
      expect(page?.markdown).toContain(`${s.origin}/v1`);
      expect(() => PageMapSchema.parse(map)).not.toThrow();
    });

    it("finds the spec behind a page that only renders with JavaScript (Scalar)", async () => {
      const s = await site({
        "/docs": {
          body: '<html><body><div id="app"></div><script id="api-reference" data-url="/openapi.json"></script><script>Scalar.createApiReference("#app", { "url": "/openapi.json" })</script></body></html>',
        },
        "/openapi.json": { type: "application/json", body: spec },
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.pages.map((p) => [p.url, p.format])).toEqual([
        [`${s.origin}/openapi.json`, "openapi"],
      ]);
      expect(map.skipped.map((p) => p.url)).toEqual([`${s.origin}/docs`]);
    });

    it("reads a YAML spec", async () => {
      const s = await site({
        "/docs": html("<h1>Docs</h1><p>See the spec.</p>", '<a href="/docs/swagger.yaml">Spec</a>'),
        "/docs/swagger.yaml": {
          type: "application/yaml",
          body: "swagger: '2.0'\ninfo:\n  title: Old API\n  version: '1'\nhost: old.test\npaths:\n  /a:\n    get:\n      responses:\n        '200':\n          description: OK\n",
        },
      });
      const map = await readDocs(`${s.origin}/docs`);
      const page = map.pages.find((p) => p.format === "openapi");
      expect(page?.title).toBe("Old API");
      expect(page?.markdown).toContain("https://old.test");
    });

    it("never reads a spec on another site", async () => {
      const other = await site({ "/openapi.json": { type: "application/json", body: spec } });
      const s = await site({
        "/docs": html(
          "<h1>Docs</h1><p>Hello</p>",
          `<a href="${other.origin}/openapi.json">Spec</a>`,
        ),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.pages.map((p) => p.url)).toEqual([`${s.origin}/docs`]);
      expect(other.hits).toEqual([]);
    });

    it("skips JSON outside the docs that isn't a spec", async () => {
      const s = await site({
        "/llms.txt": { type: "text/plain", body: "- [Data](/data/openapi.json)\n- [Docs](/docs)" },
        "/data/openapi.json": { type: "application/json", body: '{"not":"a spec"}' },
        "/docs": html("<h1>Docs</h1><p>Hello</p>"),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.pages.map((p) => p.format)).toEqual(["markdown", "html"]);
      expect(map.skipped).toEqual([
        {
          url: `${s.origin}/data/openapi.json`,
          reason: expect.stringContaining("redirects outside the docs"),
        },
      ]);
    });

    it("ignores an llms.txt answered with an HTML page (a single-page app's catch-all)", async () => {
      const s = await site({
        "/docs/llms.txt": { body: "<html>[A](/docs/a.md)</html>" },
        "/llms.txt": { body: "<html>app</html>" },
        "/docs": html("<h1>Home</h1><p>Hello</p>", '<a href="/docs/a">A</a>'),
        "/docs/a": html("<h1>A</h1><p>Page A</p>"),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.discovery).toBe("links");
    });
  });

  describe("with a sitemap", () => {
    it("follows robots.txt to a sitemap index, puts the start page's links first and other versions last", async () => {
      const s = await site({
        "/robots.txt": (o) => ({
          type: "text/plain",
          body: `User-agent: *\nAllow: /\nSitemap: ${o}/sitemap-index.xml`,
        }),
        "/sitemap-index.xml": (o) => ({
          type: "application/xml",
          body: `<sitemapindex><sitemap><loc>${o}/sitemap-docs.xml</loc></sitemap><sitemap><loc>https://other.test/s.xml</loc></sitemap></sitemapindex>`,
        }),
        "/sitemap-docs.xml": (o) => ({
          type: "application/xml",
          body: `<urlset>${["/docs/2.x/intro", "/docs/a", "/docs/b", "/docs/c", "/blog/x"]
            .map((p) => `<url><loc>${o}${p}</loc></url>`)
            .join("")}</urlset>`,
        }),
        "/docs": html(
          "<h1>Docs</h1><p>Home</p>",
          '<a href="/docs/c">C</a><a href="/docs/2.x/intro">v2</a>',
        ),
        "/docs/2.x/intro": html("<h1>Old intro</h1>"),
        "/docs/a": html("<h1>A</h1>"),
        "/docs/b": html("<h1>B</h1>"),
        "/docs/c": html("<h1>C</h1>"),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.discovery).toBe("sitemap");
      expect(map.pages.map((p) => p.title)).toEqual(["Docs", "C", "A", "B", "Old intro"]);
      expect(s.hits).not.toContain("/blog/x");
    });

    it("ignores a sitemap path answered with HTML", async () => {
      const s = await site({
        "/sitemap.xml": { body: "<html>not xml</html>" },
        "/docs": html("<h1>Docs</h1>"),
      });
      expect((await readDocs(`${s.origin}/docs`)).discovery).toBe("links");
    });
  });

  describe("following links", () => {
    it("reads breadth-first inside the start URL, up to the page limit", async () => {
      const s = await site({
        "/docs": html(
          "<h1>Home</h1>",
          '<a href="/docs/a">A</a><a href="/docs/b">B</a><a href="/pricing">$</a><a href="/docs/logo.png">logo</a>',
        ),
        "/docs/a": html("<h1>A</h1>", '<a href="/docs/a/deep">deep</a>'),
        "/docs/b": html("<h1>B</h1>"),
        "/docs/a/deep": html("<h1>Deep</h1>"),
        "/pricing": html("<h1>Pricing</h1>"),
      });
      const all = await readDocs(`${s.origin}/docs`);
      expect(all.discovery).toBe("links");
      expect(all.pages.map((p) => p.title)).toEqual(["Home", "A", "B", "Deep"]);
      expect(all.truncated).toBe(false);
      expect(s.hits).not.toContain("/pricing");
      expect(s.hits).not.toContain("/docs/logo.png");

      const two = await readDocs(`${s.origin}/docs`, { maxPages: 2, concurrency: 4 });
      expect(two.pages.map((p) => p.title)).toEqual(["Home", "A"]);
      expect(two.truncated).toBe(true);
    });

    it("reads the whole site when the start URL is its root", async () => {
      const s = await site({
        "/": html("<h1>Root</h1>", '<a href="/guide">Guide</a>'),
        "/guide": html("<h1>Guide</h1>"),
      });
      expect((await readDocs(`${s.origin}/`)).pages.map((p) => p.title)).toEqual(["Root", "Guide"]);
    });

    it("keeps one page when two links reach the same content", async () => {
      const s = await site({
        "/docs": html(
          "<h1>Home</h1>",
          '<a href="/docs/a">A</a><a href="/docs/old-a">old</a><a href="/docs/copy">copy</a>',
        ),
        "/docs/a": html("<h1>A</h1>"),
        "/docs/old-a": redirect("/docs/a"),
        "/docs/copy": html("<h1>A</h1>"),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.pages.map((p) => p.url)).toEqual([`${s.origin}/docs`, `${s.origin}/docs/a`]);
      expect(map.skipped).toEqual([
        { url: `${s.origin}/docs/copy`, reason: `same content as ${s.origin}/docs/a` },
      ]);
    });
  });

  describe("limits and failures", () => {
    it("never follows a redirect to another site", async () => {
      const other = await site({ "/x": html("<h1>Other</h1>") });
      const s = await site({
        "/docs": html("<h1>Home</h1>", '<a href="/docs/away">away</a>'),
        "/docs/away": redirect(`${other.origin}/x`, 302),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.skipped).toEqual([
        { url: `${s.origin}/docs/away`, reason: `redirects to another site (${other.origin}/x)` },
      ]);
      expect(other.hits).toEqual([]);
    });

    it("skips a page that redirects outside the docs on the same site", async () => {
      const s = await site({
        "/docs": html("<h1>Home</h1>", '<a href="/docs/old">old</a>'),
        "/docs/old": redirect("/blog/new"),
        "/blog/new": html("<h1>Blog</h1>"),
      });
      const map = await readDocs(`${s.origin}/docs`);
      expect(map.skipped).toEqual([
        {
          url: `${s.origin}/docs/old`,
          reason: `redirects outside the docs (${s.origin}/blog/new)`,
        },
      ]);
    });

    it("records pages it couldn't read, and why", async () => {
      const s = await site({
        "/docs": html(
          "<h1>Home</h1>",
          ["missing", "big", "slow", "json", "app", "private"]
            .map((p) => `<a href="/docs/${p}">${p}</a>`)
            .join(""),
        ),
        "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /docs/private" },
        "/docs/big": html(`<p>${"x".repeat(5000)}</p>`),
        "/docs/slow": { ...html("<h1>Slow</h1>"), delayMs: 1500 },
        "/docs/json": { type: "application/json", body: "{}" },
        "/docs/app": {
          body: '<html><body><div id="root"></div><script src="/app.js"></script></body></html>',
        },
        "/docs/private": html("<h1>Private</h1>"),
      });
      const map = await readDocs(`${s.origin}/docs`, { maxPageBytes: 4000, timeoutMs: 500 });
      expect(map.pages.map((p) => p.title)).toEqual(["Home"]);
      expect(
        Object.fromEntries(map.skipped.map((p) => [p.url.split("/").pop(), p.reason])),
      ).toEqual({
        missing: "HTTP 404",
        big: "larger than 4 KB",
        slow: "timed out after 0.5s",
        json: "not a docs page (application/json)",
        app: "no text in the page's main content (it may only render with JavaScript)",
        private: "disallowed by robots.txt",
      });
      expect(s.hits).not.toContain("/docs/private");
    });

    it("identifies itself and asks for markdown first", async () => {
      const s = await site({ "/docs": html("<h1>Home</h1>") });
      await readDocs(`${s.origin}/docs`);
      const page = s.headers[s.hits.indexOf("/docs")];
      expect(page?.["user-agent"]).toMatch(
        /^Shakedown\/\S+ \(\+https:\/\/github\.com\/suyashpradhan\/shakedown\)$/,
      );
      expect(page?.accept).toBe("text/markdown, text/html;q=0.9, text/plain;q=0.8");
    });

    it("refuses a site whose robots.txt says no to AI input", async () => {
      const s = await site({
        "/robots.txt": {
          type: "text/plain",
          body: "User-agent: *\nContent-Signal: ai-input=no\nAllow: /",
        },
        "/docs": html("<h1>Home</h1>"),
      });
      const error = await failure(readDocs(`${s.origin}/docs`));
      expect(error.code).toBe("DOCS_UNREADABLE");
      expect(error.message).toContain("ai-input=no");
      expect(s.hits).toEqual(["/robots.txt"]);
    });

    it("refuses a start URL that robots.txt disallows", async () => {
      const s = await site({
        "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /docs" },
      });
      const error = await failure(readDocs(`${s.origin}/docs`));
      expect(error.code).toBe("DOCS_UNREADABLE");
      expect(error.message).toContain("disallows");
    });

    it("fails when no page could be read, naming the reasons", async () => {
      const s = await site({});
      const error = await failure(readDocs(`${s.origin}/docs`));
      expect(error.code).toBe("DOCS_UNREADABLE");
      expect(error.message).toContain(`${s.origin}/docs: HTTP 404`);
    });

    it("fails for an unreachable host", async () => {
      // A port that was just free: nothing listens there.
      const probe = createServer();
      await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
      const { port } = probe.address() as AddressInfo;
      await new Promise((resolve) => probe.close(resolve));
      const error = await failure(readDocs(`http://127.0.0.1:${port}/docs`, { timeoutMs: 2000 }));
      expect(error.code).toBe("DOCS_UNREADABLE");
      expect(error.message).toContain("ECONNREFUSED");
    });

    it.each([["not a url"], ["ftp://a.test/docs"], ["file:///etc/passwd"]])(
      "rejects %s as a start URL",
      async (url) => {
        const error = await failure(readDocs(url));
        expect(error.code).toBe("INVALID_ARGUMENT");
      },
    );

    it("rejects limits out of range", async () => {
      expect((await failure(readDocs("https://a.test/", { maxPages: 0 }))).code).toBe(
        "INVALID_ARGUMENT",
      );
      expect((await failure(readDocs("https://a.test/", { concurrency: 1.5 }))).code).toBe(
        "INVALID_ARGUMENT",
      );
    });
  });
});

describe("DocsScope", () => {
  it("covers the start path and below, on the same origin only", () => {
    const scope = new DocsScope(new URL("https://acme.test/docs/"));
    expect(scope.contains("https://acme.test/docs")).toBe(true);
    expect(scope.contains("https://acme.test/docs/a/b?x=1")).toBe(true);
    expect(scope.contains("https://acme.test/docsearch")).toBe(false);
    expect(scope.contains("https://acme.test/blog")).toBe(false);
    expect(scope.contains("http://acme.test/docs/a")).toBe(false);
    expect(scope.contains("https://www.acme.test/docs/a")).toBe(false);
  });
});

describe("narrowRead", () => {
  it("says a page whose siblings are the docs read alone, and offers the site root", () => {
    expect(
      narrowRead("https://developer.entur.org/pages-journeyplanner-journeyplanner/", 1),
    ).toEqual({
      scope: "/pages-journeyplanner-journeyplanner/",
      widerUrl: "https://developer.entur.org/",
    });
  });

  it("offers the parent folder of a deeper page", () => {
    expect(narrowRead("https://acme.test/docs/guides/auth?tab=1#top", 2)).toEqual({
      scope: "/docs/guides/auth/",
      widerUrl: "https://acme.test/docs/guides/",
    });
  });

  it("is quiet from the site root, or once enough pages were read", () => {
    expect(narrowRead("https://acme.test/", 1)).toBeUndefined();
    expect(narrowRead("https://acme.test", 0)).toBeUndefined();
    expect(narrowRead("https://acme.test/docs/", NARROW_READ_PAGES)).toBeUndefined();
    expect(narrowRead("https://acme.test/docs/", NARROW_READ_PAGES - 1)).toBeDefined();
  });
});

describe("isOtherVersion", () => {
  const scope = new DocsScope(new URL("https://acme.test/docs"));
  it.each([
    ["https://acme.test/docs/3.8.1/intro", true],
    ["https://acme.test/docs/2.x", true],
    ["https://acme.test/docs/v2/intro", true],
    ["https://acme.test/docs/next/intro", true],
    ["https://acme.test/docs/intro", false],
    ["https://acme.test/docs/http2-push", false],
    ["https://acme.test/docs/v2-migration", false],
  ])("%s → %s", (url, expected) => {
    expect(isOtherVersion(url, scope)).toBe(expected);
  });

  it("doesn't count the version the start URL points at", () => {
    const v2 = new DocsScope(new URL("https://acme.test/docs/2.x"));
    expect(isOtherVersion("https://acme.test/docs/2.x/intro", v2)).toBe(false);
  });
});

describe("readDocs with an AbortSignal", () => {
  it("throws ABORTED and makes no request once aborted", async () => {
    let requests = 0;
    const fetch: typeof globalThis.fetch = async () => {
      requests++;
      return new Response("<html></html>", { headers: { "content-type": "text/html" } });
    };
    await expect(
      readDocs("https://docs.example.test/", { fetch, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: "ABORTED" });
    expect(requests).toBe(0);
  });
});

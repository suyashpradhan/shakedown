import {
  type DocsDiscovery,
  type DocsPage,
  HttpUrlSchema,
  type PageMap,
  PageMapSchema,
  SCHEMA_VERSION,
  ShakedownError,
  type SkippedPage,
} from "@shakedownhq/schemas";
import { sha256Hex } from "../hash.js";
import { mapLimit } from "../map-limit.js";
import { SHAKEDOWN_VERSION } from "../version.js";
import {
  absolute,
  extractLinks,
  type FoundLink,
  findSpecUrls,
  looksLikePage,
  looksLikeSpec,
  parseLlmsTxt,
  parseSitemap,
} from "./discover.js";
import { type Fetched, type FetchLimits, fetchText } from "./fetch.js";
import { htmlToMarkdown } from "./html-to-markdown.js";
import { openApiToMarkdown, parseOpenApi } from "./openapi.js";
import { ALLOW_ALL, parseRobots, type Robots } from "./robots.js";

// The docs reader: a docs URL in, a page map out (ADR 0029).
//
// 1. Read robots.txt: which paths may be fetched, and whether the site allows
//    its content to be used as AI input at all.
// 2. Find the pages: llms.txt, else sitemap.xml, else follow links. An
//    llms.txt is also read as a page itself (ADR 0036).
// 3. Read each page as markdown: as served if the server sends markdown, an
//    OpenAPI document written out as markdown, else the HTML page's main
//    content, converted.
//
// Only pages inside the start URL are read: same origin, and under its path.
// `https://resend.com/docs` covers `/docs` and `/docs/…`, not `/pricing`.
// An OpenAPI document the docs point at may be anywhere on the same origin
// (ADR 0036): specs often live under the API's path, not the docs'.

export const DEFAULT_MAX_PAGES = 50;
export const MAX_MAX_PAGES = 1000;
export const DEFAULT_READ_CONCURRENCY = 4;
const MAX_READ_CONCURRENCY = 16;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_PAGE_BYTES = 2 * 1024 * 1024;
/** llms.txt, sitemaps and robots.txt can be big lists; still bounded. */
const MAX_INDEX_BYTES = 10 * 1024 * 1024;
/** Sitemap indexes can nest; at most this many sitemaps are read. */
const MAX_SITEMAPS = 20;

const ACCEPT_PAGE = "text/markdown, text/html;q=0.9, text/plain;q=0.8";
const ACCEPT_TEXT = "text/plain, text/markdown, */*;q=0.5";
const ACCEPT_XML = "application/xml, text/xml, */*;q=0.5";

export interface ReadDocsOptions {
  /** Pages read at most; the rest are counted in `truncated`. Default 50. */
  maxPages?: number;
  /** Requests in flight at once. Default 4. */
  concurrency?: number;
  /** Per request, including the body. Default 15 s. */
  timeoutMs?: number;
  /** Larger pages are skipped. Default 2 MB. */
  maxPageBytes?: number;
  /** For tests. Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** For tests. */
  now?: () => Date;
  /** Stops the read: it throws ABORTED. */
  signal?: AbortSignal;
}

/** Which pages are in scope: same origin as the start URL, and at or under its path. */
export class DocsScope {
  readonly origin: string;
  /** The start URL's path without a trailing slash; "" for the whole site. */
  readonly prefix: string;

  constructor(start: URL) {
    this.origin = start.origin;
    this.prefix = start.pathname.replace(/\/+$/, "");
  }

  contains(url: string): boolean {
    const parsed = new URL(url);
    if (parsed.origin !== this.origin) return false;
    const path = parsed.pathname;
    return this.prefix === "" || path === this.prefix || path.startsWith(`${this.prefix}/`);
  }

  /** In scope, or an OpenAPI document on the same origin, wherever its path. */
  admits(url: string): boolean {
    return this.contains(url) || (new URL(url).origin === this.origin && looksLikeSpec(url));
  }
}

/** Fewer pages than this, from a start URL below the site root, is a narrow read (ADR 0068). */
export const NARROW_READ_PAGES = 3;

/** Why a read found so few pages, and the URL one level up to check instead. */
export interface NarrowRead {
  /** The path pages had to be at or under, with a trailing slash: `/pages-journeyplanner-journeyplanner/`. */
  scope: string;
  /** The start URL's parent folder: the site root for a top-level page. */
  widerUrl: string;
}

/**
 * Whether a read was narrow: it started below the site root and found fewer
 * than `NARROW_READ_PAGES` pages. Pages are read, and docs reads counted, only
 * at or under the start URL's path, so a start URL that is one page of a site
 * whose pages are siblings (`/pages-a/`, `/pages-b/`) reads that page alone.
 * The scope is kept (ADR 0034); this only says so, and where to start instead.
 */
export function narrowRead(startUrl: string, pagesRead: number): NarrowRead | undefined {
  if (pagesRead >= NARROW_READ_PAGES) return undefined;
  const scope = new DocsScope(new URL(startUrl));
  if (scope.prefix === "") return undefined;
  const parent = scope.prefix.slice(0, scope.prefix.lastIndexOf("/") + 1);
  return { scope: `${scope.prefix}/`, widerUrl: `${scope.origin}${parent}` };
}

/**
 * Reads a docs site into a page map.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` for a URL that isn't http(s), or bad limits
 * @throws ShakedownError `DOCS_UNREADABLE` if robots.txt forbids it, or no page could be read
 */
export async function readDocs(startUrl: string, options: ReadDocsOptions = {}): Promise<PageMap> {
  const start = parseStartUrl(startUrl);
  const maxPages = checkedInt("maxPages", options.maxPages ?? DEFAULT_MAX_PAGES, 1, MAX_MAX_PAGES);
  const concurrency = checkedInt(
    "concurrency",
    options.concurrency ?? DEFAULT_READ_CONCURRENCY,
    1,
    MAX_READ_CONCURRENCY,
  );
  const limits: FetchLimits = {
    fetch: options.fetch ?? globalThis.fetch,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: options.maxPageBytes ?? DEFAULT_MAX_PAGE_BYTES,
    userAgent: `Shakedown/${SHAKEDOWN_VERSION} (+https://github.com/suyashpradhan/shakedown)`,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  };
  const indexLimits: FetchLimits = {
    ...limits,
    maxBytes: Math.max(limits.maxBytes, MAX_INDEX_BYTES),
  };
  const scope = new DocsScope(start);
  const startHref = start.href;

  const robots = await readRobots(scope, indexLimits);
  if (robots.signals["ai-input"] === "no") {
    throw new ShakedownError(
      "DOCS_UNREADABLE",
      `${scope.origin}/robots.txt says its content may not be used as AI input (Content-Signal: ai-input=no)`,
      {
        hint: "Shakedown respects that. If these are your docs, change the signal, or write tasks by hand.",
      },
    );
  }
  if (!robots.allows(pathOf(startHref))) {
    throw new ShakedownError(
      "DOCS_UNREADABLE",
      `${scope.origin}/robots.txt disallows ${startHref}`,
      {
        hint: "Shakedown respects robots.txt. Point it at a part of the docs that robots.txt allows.",
      },
    );
  }

  const reader = new PageReader(scope, robots, limits);
  let discovery: DocsDiscovery;
  let truncated: boolean;

  // The llms.txt is written for models: its own text is a page, first, even
  // when it lists nothing in scope.
  const llms = await findLlmsTxt(scope, indexLimits);
  if (llms !== undefined) reader.addText(llms.url, llms.text);
  const listed =
    llms !== undefined && llms.links.length > 0
      ? { discovery: "llms.txt" as const, links: llms.links }
      : await findSitemap(scope, robots, indexLimits);
  if (listed?.discovery === "llms.txt") {
    // The author's own list, in the author's order. The start page is left
    // out: it's usually the HTML twin of a listed .md page.
    discovery = "llms.txt";
    const candidates = preferCurrent(uniqueInScope(listed.links, scope), scope);
    const room = Math.max(0, maxPages - reader.count);
    truncated = candidates.length > room;
    await mapLimit(candidates.slice(0, room), concurrency, (link) => reader.read(link));
  } else if (listed !== undefined) {
    // A sitemap lists everything, old versions included, in no useful order.
    // The start page's own links (its navigation) say what's current, so
    // those come first, then the rest of the sitemap.
    discovery = "sitemap";
    const startHtml = await reader.read({ url: startHref });
    const linked = startHtml === undefined ? [] : pageLinks(startHtml, startHref);
    const candidates = preferCurrent(
      uniqueInScope([...linked, ...listed.links], scope).filter((link) => link.url !== startHref),
      scope,
    );
    const room = Math.max(0, maxPages - reader.count);
    truncated = candidates.length > room;
    await mapLimit(candidates.slice(0, room), concurrency, (link) => reader.read(link));
  } else {
    discovery = "links";
    truncated = await crawl(startHref, scope, reader, maxPages, concurrency, reader.count);
  }

  const { pages, skipped } = reader.finish();
  if (pages.length === 0) {
    const reasons = skipped.slice(0, 3).map((s) => `${s.url}: ${s.reason}`);
    throw new ShakedownError(
      "DOCS_UNREADABLE",
      `no docs page could be read from ${startHref}${reasons.length ? `:\n${reasons.join("\n")}` : ""}`,
      { hint: "Check the URL in a browser. Pages that only render with JavaScript can't be read." },
    );
  }

  return PageMapSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    startUrl: startHref,
    readAt: (options.now?.() ?? new Date()).toISOString(),
    discovery,
    pages,
    skipped,
    truncated,
  });
}

/**
 * Reads pages. Reads run concurrently and finish in any order, so results
 * carry the position each page had when it was found, and `finish` sorts by
 * it. Duplicates are removed there too: the first page in discovery order
 * wins, whichever response came back first.
 */
class PageReader {
  readonly #pages: Array<{ order: number; page: DocsPage }> = [];
  readonly #skipped: Array<{ order: number; skip: SkippedPage }> = [];
  readonly #distinct = new Set<string>();
  #next = 0;

  constructor(
    private readonly scope: DocsScope,
    private readonly robots: Robots,
    private readonly limits: FetchLimits,
  ) {}

  /** Pages read so far with distinct content: what counts against the page limit. */
  get count(): number {
    return this.#distinct.size;
  }

  /** Reads one page. Returns the HTML for link-following, if it was an HTML page. */
  async read(link: FoundLink): Promise<string | undefined> {
    const order = this.#next++;
    const skip = (reason: string) => this.#skipped.push({ order, skip: { url: link.url, reason } });
    if (!this.robots.allows(pathOf(link.url))) {
      skip("disallowed by robots.txt");
      return undefined;
    }
    const fetched: Fetched = await fetchText(link.url, this.scope.origin, ACCEPT_PAGE, this.limits);
    if (!fetched.ok) {
      skip(fetched.reason);
      return undefined;
    }
    const spec = mayBeSpec(fetched.contentType, fetched.url)
      ? parseOpenApi(fetched.text)
      : undefined;
    if (!(spec === undefined ? this.scope.contains(fetched.url) : this.scope.admits(fetched.url))) {
      skip(`redirects outside the docs (${fetched.url})`);
      return undefined;
    }
    if (spec !== undefined) {
      const { title, markdown } = openApiToMarkdown(spec, fetched.url);
      this.#keep(order, { url: fetched.url, title, format: "openapi", markdown });
      return undefined;
    }
    const kind = pageKind(fetched.contentType, fetched.url);
    if (kind === undefined) {
      skip(`not a docs page (${fetched.contentType.split(";")[0] || "no content type"})`);
      return undefined;
    }

    let title: string;
    let markdown: string;
    if (kind === "markdown") {
      markdown = fetched.text.trim();
      title = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? link.title ?? "";
    } else {
      ({ title, markdown } = htmlToMarkdown(fetched.text, fetched.url));
      title ||= link.title ?? "";
    }
    const links = kind === "html" ? fetched.text : undefined;
    if (markdown === "") {
      skip("no text in the page's main content (it may only render with JavaScript)");
      return links;
    }
    this.#keep(order, { url: fetched.url, title, format: kind, markdown });
    return links;
  }

  /** A page whose text is already in hand: the llms.txt. */
  addText(url: string, text: string): void {
    const order = this.#next++;
    if (!this.robots.allows(pathOf(url))) {
      this.#skipped.push({ order, skip: { url, reason: "disallowed by robots.txt" } });
      return;
    }
    const markdown = text.trim();
    if (markdown === "") return;
    const title = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "llms.txt";
    this.#keep(order, { url, title, format: "markdown", markdown });
  }

  #keep(order: number, page: Omit<DocsPage, "hash">): void {
    const hash = sha256Hex(page.markdown);
    this.#distinct.add(hash);
    this.#pages.push({ order, page: { ...page, hash } });
  }

  /** Pages and skips in discovery order, without duplicates. */
  finish(): { pages: DocsPage[]; skipped: SkippedPage[] } {
    const byOrder = <T extends { order: number }>(items: T[]) =>
      [...items].sort((a, b) => a.order - b.order);
    const urls = new Set<string>();
    const hashes = new Map<string, string>();
    const pages: DocsPage[] = [];
    const duplicates: Array<{ order: number; skip: SkippedPage }> = [];
    for (const { order, page } of byOrder(this.#pages)) {
      // Two links that redirect to the same page: keep the first, silently.
      if (urls.has(page.url)) continue;
      urls.add(page.url);
      const twin = hashes.get(page.hash);
      if (twin !== undefined) {
        duplicates.push({ order, skip: { url: page.url, reason: `same content as ${twin}` } });
        continue;
      }
      hashes.set(page.hash, page.url);
      pages.push(page);
    }
    const skipped = byOrder([...this.#skipped, ...duplicates]).map(({ skip }) => skip);
    return { pages, skipped };
  }
}

/**
 * Breadth-first from the start page, reading up to `maxPages` pages.
 * Returns true if pages were left unread.
 */
async function crawl(
  startHref: string,
  scope: DocsScope,
  reader: PageReader,
  maxPages: number,
  concurrency: number,
  alreadyRead: number,
): Promise<boolean> {
  const queue: string[] = [startHref];
  // Links to other versions of the docs wait until the current ones are read.
  const later: string[] = [];
  const queued = new Set(queue);
  let attempted = alreadyRead;
  while ((queue.length > 0 || later.length > 0) && reader.count < maxPages) {
    // Never start more reads than pages still wanted, so the limit holds.
    const room = Math.min(concurrency, maxPages - reader.count);
    const wave = queue.length > 0 ? queue.splice(0, room) : later.splice(0, room);
    attempted += wave.length;
    const htmls = await Promise.all(wave.map((url) => reader.read({ url })));
    htmls.forEach((html, i) => {
      const from = wave[i];
      if (html === undefined || from === undefined) return;
      for (const { url } of pageLinks(html, from)) {
        if (!queued.has(url) && scope.admits(url) && looksLikePage(url)) {
          queued.add(url);
          (isOtherVersion(url, scope) ? later : queue).push(url);
        }
      }
    });
    if (attempted > maxPages * 4) break; // a site of mostly broken links
  }
  return queue.length > 0 || later.length > 0;
}

async function readRobots(scope: DocsScope, limits: FetchLimits): Promise<Robots> {
  const fetched = await fetchText(`${scope.origin}/robots.txt`, scope.origin, ACCEPT_TEXT, limits);
  // No robots.txt (or an HTML error page in its place) means no rules.
  if (!fetched.ok || fetched.contentType.includes("html")) return ALLOW_ALL;
  return parseRobots(fetched.text);
}

/** The llms.txt in the docs folder, else at the site root: its text, and its links in scope. */
async function findLlmsTxt(
  scope: DocsScope,
  limits: FetchLimits,
): Promise<{ url: string; text: string; links: FoundLink[] } | undefined> {
  const candidates = unique([
    `${scope.origin}${scope.prefix}/llms.txt`,
    `${scope.origin}/llms.txt`,
  ]);
  for (const url of candidates) {
    const fetched = await fetchText(url, scope.origin, ACCEPT_TEXT, limits);
    // Single-page apps answer every path with their HTML shell and a 200.
    if (!fetched.ok || fetched.contentType.includes("html")) continue;
    if (fetched.text.trim() === "") continue;
    const links = parseLlmsTxt(fetched.text, fetched.url).filter((l) => scope.admits(l.url));
    return { url: fetched.url, text: fetched.text, links };
  }
  return undefined;
}

/** Pages from the sitemaps robots.txt names, else `sitemap.xml` in the docs folder or at the root. */
async function findSitemap(
  scope: DocsScope,
  robots: Robots,
  limits: FetchLimits,
): Promise<{ discovery: DocsDiscovery; links: FoundLink[] } | undefined> {
  const named = robots.sitemaps
    .map((s) => absolute(s, `${scope.origin}/`))
    .filter((s): s is string => s !== undefined && new URL(s).origin === scope.origin);
  const queue = unique(
    named.length > 0
      ? named
      : [`${scope.origin}${scope.prefix}/sitemap.xml`, `${scope.origin}/sitemap.xml`],
  );
  const visited = new Set<string>();
  const pages: FoundLink[] = [];
  while (queue.length > 0 && visited.size < MAX_SITEMAPS) {
    const url = queue.shift() as string;
    if (visited.has(url)) continue;
    visited.add(url);
    const fetched = await fetchText(url, scope.origin, ACCEPT_XML, limits);
    if (!fetched.ok || !/<(?:urlset|sitemapindex)[\s>]/i.test(fetched.text)) continue;
    const parsed = parseSitemap(fetched.text, fetched.url);
    for (const child of parsed.sitemaps) {
      if (new URL(child).origin === scope.origin) queue.push(child);
    }
    for (const page of parsed.pages) {
      if (scope.contains(page)) pages.push({ url: page });
    }
  }
  return pages.length > 0 ? { discovery: "sitemap", links: pages } : undefined;
}

/**
 * True if the URL's path, below the start URL, has a segment naming a docs
 * version: `3.8.1`, `2.x`, `v2`, `next`, `canary`, `nightly`. Pointing the
 * start URL at a version (`/docs/2.x`) puts that version in the prefix, so
 * its pages don't count as "other".
 */
export function isOtherVersion(url: string, scope: DocsScope): boolean {
  const below = new URL(url).pathname.slice(scope.prefix.length);
  return below
    .split("/")
    .some((segment) => /^v?\d+(?:\.(?:\d+|x))+$|^v\d+$|^(?:next|canary|nightly)$/i.test(segment));
}

/** Same links, other versions last (stable: order is kept within each group). */
function preferCurrent(links: FoundLink[], scope: DocsScope): FoundLink[] {
  const current = links.filter((link) => !isOtherVersion(link.url, scope));
  const other = links.filter((link) => isOtherVersion(link.url, scope));
  return [...current, ...other];
}

/** A page's links, then the OpenAPI documents it points at in other ways. */
function pageLinks(html: string, pageUrl: string): FoundLink[] {
  return [...extractLinks(html, pageUrl), ...findSpecUrls(html, pageUrl).map((url) => ({ url }))];
}

function uniqueInScope(links: FoundLink[], scope: DocsScope): FoundLink[] {
  const seen = new Set<string>();
  return links.filter((link) => {
    if (seen.has(link.url) || !scope.admits(link.url) || !looksLikePage(link.url)) return false;
    seen.add(link.url);
    return true;
  });
}

/** JSON or YAML by its content type, or a spec-like file name: worth trying as an OpenAPI document. */
function mayBeSpec(contentType: string, url: string): boolean {
  return /json|yaml/.test(contentType) || looksLikeSpec(url);
}

function pageKind(contentType: string, url: string): "markdown" | "html" | undefined {
  if (/text\/(?:x-)?markdown/.test(contentType)) return "markdown";
  if (contentType.includes("text/html") || contentType.includes("application/xhtml+xml"))
    return "html";
  if (
    contentType.includes("text/plain") &&
    /\.(?:md|mdx|markdown|txt)$/i.test(new URL(url).pathname)
  ) {
    return "markdown";
  }
  return undefined;
}

function parseStartUrl(input: string): URL {
  const parsed = HttpUrlSchema.safeParse(input);
  if (!parsed.success) {
    throw new ShakedownError("INVALID_ARGUMENT", `not an http(s) URL: ${input}`, {
      hint: "Give the full address of your docs, e.g. https://example.com/docs",
    });
  }
  const url = new URL(parsed.data);
  url.hash = "";
  return url;
}

function checkedInt(name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `${name} must be a whole number from ${min} to ${max}, got ${value}`,
    );
  }
  return value;
}

function pathOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

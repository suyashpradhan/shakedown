import { parseHTML } from "linkedom";

// Finding the pages of a docs site, three ways (ADR 0029):
// llms.txt (the author's list), sitemap.xml, or the links on the pages.
// OpenAPI documents are found wherever a page points at one (ADR 0036).

export interface FoundLink {
  url: string;
  /** Link text, where the source has one (llms.txt). */
  title?: string;
}

/** File extensions that are never docs pages. */
const NOT_A_PAGE =
  /\.(?:png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|map|woff2?|ttf|eot|pdf|zip|gz|tgz|mp4|webm|mp3|wav|xml|rss|atom)$/i;

/**
 * Every markdown link in an llms.txt (https://llmstxt.org), resolved against
 * the file's own URL, in order. Prose links count too: Stripe's file has some.
 * Links to other llms*.txt files are left out; they list the same pages.
 */
export function parseLlmsTxt(text: string, fileUrl: string): FoundLink[] {
  const links: FoundLink[] = [];
  for (const match of text.matchAll(/\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const url = absolute(match[2], fileUrl);
    if (url === undefined || /\/llms(?:-[\w-]+)?\.txt$/i.test(new URL(url).pathname)) continue;
    const title = match[1]?.trim();
    links.push(title ? { url, title } : { url });
  }
  return links;
}

/**
 * The `<loc>`s of a sitemap. A sitemap index lists more sitemaps instead of
 * pages; those come back in `sitemaps`.
 */
export function parseSitemap(
  xml: string,
  fileUrl: string,
): { pages: string[]; sitemaps: string[] } {
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const locs: string[] = [];
  for (const match of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) {
    const url = absolute(decodeXml(match[1] ?? ""), fileUrl);
    if (url !== undefined) locs.push(url);
  }
  return isIndex ? { pages: [], sitemaps: locs } : { pages: locs, sitemaps: [] };
}

/** Every `<a href>` on an HTML page, absolute and without fragments. */
export function extractLinks(html: string, pageUrl: string): FoundLink[] {
  const { document } = parseHTML(html);
  const links: FoundLink[] = [];
  for (const anchor of Array.from(document.querySelectorAll("a[href]")) as Array<{
    getAttribute(name: string): string | null;
  }>) {
    const url = absolute(anchor.getAttribute("href"), pageUrl);
    if (url !== undefined) links.push({ url });
  }
  return links;
}

/** A path that names an OpenAPI or Swagger document: `openapi.json`, `swagger.yaml`, `openapi-v2.yml`. */
const SPEC_FILE = /(?:^|\/)(?:openapi|swagger)[\w.-]*\.(?:json|ya?ml)$/i;

/** True for a URL that looks like an OpenAPI or Swagger document (ADR 0036). */
export function looksLikeSpec(url: string): boolean {
  return SPEC_FILE.test(new URL(url).pathname);
}

/**
 * OpenAPI documents a page points at, wherever it does: a link, a
 * `data-openapi-url` attribute (Scalar), `spec-url` (Redoc), or the `url` in
 * an inline script that configures a JavaScript reference. Any quoted string
 * ending in a spec-like file name counts. Absolute, in page order, unique.
 */
export function findSpecUrls(html: string, pageUrl: string): string[] {
  const urls = new Set<string>();
  for (const match of html.matchAll(/["']([^"'\s<>]*\.(?:json|ya?ml))["']/gi)) {
    const url = absolute(match[1], pageUrl);
    if (url !== undefined && looksLikeSpec(url)) urls.add(url);
  }
  return [...urls];
}

/** True for URLs that could be a docs page: not an image, script, archive or feed. */
export function looksLikePage(url: string): boolean {
  return !NOT_A_PAGE.test(new URL(url).pathname);
}

/** An absolute http(s) URL without its `#fragment`, or undefined. */
export function absolute(href: string | null | undefined, base: string): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

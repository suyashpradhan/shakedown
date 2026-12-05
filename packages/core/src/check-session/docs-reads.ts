import type { HttpExchange } from "@shakedown-dev/schemas";
import { looksLikeSpec } from "../docs/discover.js";

// How many docs pages an agent read (ADR 0034). A pass that read no docs says
// the model knew the API already, not that the docs work, so `shakedown check`
// reports the two apart. Counted in code from the proxy's record.

/** Content types a docs page is served as. JSON, images and the like are not pages. */
const PAGE_TYPE =
  /^(?:text\/html|text\/markdown|text\/x-markdown|text\/plain|application\/xhtml\+xml)\b/i;

/**
 * Distinct docs pages fetched successfully. A page is a GET with a 2xx
 * response on the docs host that is one of:
 * - at or under the docs root's path, served as a page (HTML, markdown or
 *   plain text; or with no content type at all). When the docs live at the
 *   root of the API's own host, the API's JSON answers are not docs (ADR 0036);
 * - an `llms.txt` / `llms-full.txt` anywhere on that host;
 * - an OpenAPI document anywhere on that host (`openapi.json`, `swagger.yaml`, …).
 *
 * Query strings, fragments and a trailing slash don't make a page distinct.
 * Blocked and failed requests, redirects and error pages don't count.
 */
export function docsPagesRead(exchanges: readonly HttpExchange[], docsUrl: string): number {
  const pages = new Set<string>();
  for (const exchange of exchanges) {
    const page = docsPageOf(exchange, docsUrl);
    if (page !== undefined) pages.add(page);
  }
  return pages.size;
}

/**
 * The docs page an exchange read, by its path without a trailing slash, or
 * undefined if it didn't read one (by the rules of `docsPagesRead`).
 */
export function docsPageOf(exchange: HttpExchange, docsUrl: string): string | undefined {
  const status = exchange.response?.status;
  if (exchange.blocked !== undefined || status === undefined || status < 200 || status > 299) {
    return undefined;
  }
  if (exchange.request.method.toUpperCase() !== "GET") return undefined;
  let url: URL;
  try {
    url = new URL(exchange.request.url);
  } catch {
    return undefined;
  }
  const root = new URL(docsUrl);
  if (url.hostname !== root.hostname) return undefined;
  const path = withoutTrailingSlash(url.pathname);
  if (/\/llms(-full)?\.txt$/.test(path) || looksLikeSpec(url.href)) return path;
  const rootPath = withoutTrailingSlash(root.pathname);
  const underRoot = rootPath === "" || path === rootPath || path.startsWith(`${rootPath}/`);
  const type = header(exchange.response?.headers ?? {}, "content-type");
  return underRoot && (type === undefined || PAGE_TYPE.test(type.trim())) ? path : undefined;
}

/** A header's value, whatever its case in the record: the proxy keeps the server's casing. */
function header(headers: Record<string, string>, name: string): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return undefined;
}

function withoutTrailingSlash(path: string): string {
  return path.replace(/\/+$/, "");
}

import type { HttpExchange } from "@shakedown-dev/schemas";

// How many docs pages an agent read (ADR 0034). A pass that read no docs says
// the model knew the API already, not that the docs work, so `shakedown check`
// reports the two apart. Counted in code from the proxy's record.

/**
 * Distinct docs pages fetched successfully: URLs on the docs host, at or under
 * the docs root's path (or an `llms.txt` / `llms-full.txt` anywhere on that
 * host), that got a 2xx response. Query strings, fragments and a trailing
 * slash don't make a page distinct. Blocked and failed requests, redirects and
 * error pages don't count.
 */
export function docsPagesRead(exchanges: readonly HttpExchange[], docsUrl: string): number {
  const root = new URL(docsUrl);
  const rootPath = withoutTrailingSlash(root.pathname);
  const pages = new Set<string>();
  for (const exchange of exchanges) {
    const status = exchange.response?.status;
    if (exchange.blocked !== undefined || status === undefined || status < 200 || status > 299) {
      continue;
    }
    let url: URL;
    try {
      url = new URL(exchange.request.url);
    } catch {
      continue;
    }
    if (url.hostname !== root.hostname) continue;
    const path = withoutTrailingSlash(url.pathname);
    const underRoot = rootPath === "" || path === rootPath || path.startsWith(`${rootPath}/`);
    if (underRoot || /\/llms(-full)?\.txt$/.test(path)) pages.add(path);
  }
  return pages.size;
}

function withoutTrailingSlash(path: string): string {
  return path.replace(/\/+$/, "");
}

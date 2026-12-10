import type { HttpExchange } from "@shakedownhq/schemas";
import { docsPageOf } from "../check-session/docs-reads.js";
import { looksLikeSpec } from "../docs/discover.js";

// Two things a passing run's requests can say about the docs (ADR 0079):
//
// - A spec probe: the agent looked for an OpenAPI document or an API root at a
//   well-known path, and found nothing. It's a habit, not a wrong request the
//   docs caused, so it doesn't lower the score; the report counts it as a tip.
// - A recovered error: the API refused a request (400, 422, 428…), and a later
//   request to the same endpoint succeeded. The agent learned from the API's
//   error what the docs didn't tell it, so it's a docs-gap finding by rule.

/** Last path segments agents try when looking for a spec, docs or a health check. */
const DISCOVERY = new Set([
  "openapi",
  "swagger",
  "swagger-ui",
  "swagger-ui.html",
  "api-docs",
  "docs",
  "redoc",
  "spec",
  "health",
  "healthz",
  "ping",
  "status",
  "version",
  "llms.txt",
  "llms-full.txt",
  "robots.txt",
  "sitemap.xml",
]);

/** A bare API root: `/`, `/api`, `/v1`, `/api/v2`. */
const API_ROOT = /^(?:\/api)?(?:\/v\d+)?\/?$/i;

/**
 * True for a refused GET or HEAD to a well-known discovery path: an OpenAPI
 * or Swagger file, `/api-docs`, `/health`, a bare API root. Agents probe these
 * before reading the docs; the product's answer says nothing about the docs.
 */
export function isSpecProbe(exchange: HttpExchange): boolean {
  if (exchange.blocked !== undefined) return false;
  const method = exchange.request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;
  const status = exchange.response?.status;
  if (status === undefined || status < 400 || status > 499) return false;
  let path: string;
  try {
    path = new URL(exchange.request.url).pathname;
  } catch {
    return false;
  }
  if (API_ROOT.test(path) || path.toLowerCase().startsWith("/.well-known/")) return true;
  if (looksLikeSpec(exchange.request.url)) return true;
  const last = path.replace(/\/+$/, "").split("/").at(-1)?.toLowerCase() ?? "";
  return DISCOVERY.has(last);
}

/**
 * Statuses that say the request itself was wrong in a way docs could have
 * prevented: a missing header, a malformed or invalid body, a precondition.
 * Left out: 401 and 403 (mostly the agent's key setup, or whose resource it
 * is), 404 (a guessed id), 409 and 429 (the server's state, not the request).
 */
const RECOVERABLE = new Set([400, 405, 406, 412, 415, 422, 428]);

/** An error the API answered before a later request to the same endpoint succeeded. */
export interface RecoveredError {
  method: string;
  /** The path with ids replaced by `{id}`: `/api/v1/orders/{id}`. */
  endpoint: string;
  status: number;
  /** The error code from a JSON error body, when it has one. */
  code?: string;
  /** What the API said, shortened. */
  message: string;
  /** The exchange that failed. */
  exchangeId: string;
  /** The docs path most likely to cover the endpoint: from pages read before the error, else after. */
  page?: string;
}

/** Characters of the API's message kept. */
const MESSAGE_CHARS = 200;

/**
 * The errors a run recovered from, at most one per endpoint (the first), in
 * the order they happened. Requests are the product's, in time order.
 */
export function recoveredErrors(
  requests: readonly HttpExchange[],
  docsUrl: string,
): RecoveredError[] {
  const sorted = [...requests]
    .filter((h) => h.category !== "llm" && h.blocked === undefined)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const found = new Map<string, RecoveredError>();
  sorted.forEach((h, i) => {
    const status = h.response?.status;
    if (status === undefined || !RECOVERABLE.has(status) || isSpecProbe(h)) return;
    const endpoint = endpointOf(h.request.url);
    if (endpoint === undefined) return;
    const method = h.request.method.toUpperCase();
    const key = `${method} ${endpoint}`;
    if (found.has(key)) return;
    const later = sorted.slice(i + 1).some((next) => {
      const ok = next.response?.status;
      return (
        ok !== undefined &&
        ok >= 200 &&
        ok <= 299 &&
        next.request.method.toUpperCase() === method &&
        endpointOf(next.request.url) === endpoint
      );
    });
    if (!later) return;
    const said = errorBody(h.response?.body?.text);
    // A page read before the error, else one read after: agents often go to
    // the docs once the API refuses them.
    const page =
      coveringPage(sorted.slice(0, i), endpoint, docsUrl) ??
      coveringPage(sorted.slice(i + 1), endpoint, docsUrl);
    found.set(key, {
      method,
      endpoint,
      status,
      ...(said.code === undefined ? {} : { code: said.code }),
      message: said.message,
      exchangeId: h.id,
      ...(page === undefined ? {} : { page }),
    });
  });
  return [...found.values()];
}

/** The URL's path with id-like segments as `{id}`, or undefined for a URL that doesn't parse. */
export function endpointOf(url: string): string | undefined {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return undefined;
  }
  const segments = path
    .replace(/\/+$/, "")
    .split("/")
    .map((s) => (looksLikeId(s) ? "{id}" : s));
  return segments.join("/") || "/";
}

/** A segment with a digit in it, or a prefixed id (`ord_5f2a`), or a UUID. */
function looksLikeId(segment: string): boolean {
  if (segment === "") return false;
  if (/^v\d+$/i.test(segment)) return false;
  return /\d/.test(segment) || /^[a-z]+_[a-z0-9]+$/i.test(segment);
}

/** The error code and message from a JSON error body, else the body's start. */
export function errorBody(text: string | undefined): { code?: string; message: string } {
  const clip = (s: string) => {
    const one = s.replace(/\s+/g, " ").trim();
    return one.length <= MESSAGE_CHARS ? one : `${one.slice(0, MESSAGE_CHARS - 1)}…`;
  };
  if (text === undefined || text.trim() === "") return { message: "(no body)" };
  try {
    const parsed: unknown = JSON.parse(text);
    const inner =
      typeof parsed === "object" && parsed !== null && "error" in parsed ? parsed.error : parsed;
    if (typeof inner === "string") return { message: clip(inner) };
    if (typeof inner === "object" && inner !== null) {
      const record = inner as Record<string, unknown>;
      const code = typeof record.code === "string" ? record.code : undefined;
      const message =
        typeof record.message === "string"
          ? record.message
          : typeof record.detail === "string"
            ? record.detail
            : JSON.stringify(inner);
      return { ...(code === undefined ? {} : { code }), message: clip(message) };
    }
  } catch {
    // Not JSON: the text itself.
  }
  return { message: clip(text) };
}

/**
 * The docs page read before the error that names the endpoint's resource path
 * the most (`/api/v1/orders` for `/api/v1/orders/{id}`). The latest read wins a
 * tie. Undefined when no page read names it.
 */
function coveringPage(
  before: readonly HttpExchange[],
  endpoint: string,
  docsUrl: string,
): string | undefined {
  const resource = endpoint.split("/{id}")[0] ?? endpoint;
  if (resource === "" || resource === "/") return undefined;
  let best: { page: string; hits: number } | undefined;
  for (const h of before) {
    const page = docsPageOf(h, docsUrl);
    if (page === undefined) continue;
    const hits = (h.response?.body?.text ?? "").split(resource).length - 1;
    if (hits > 0 && (best === undefined || hits >= best.hits)) best = { page, hits };
  }
  return best?.page;
}

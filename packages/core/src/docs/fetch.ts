import { abortedError } from "../abort.js";
import { absolute } from "./discover.js";

// One GET, with the limits a crawler of someone else's site needs: a timeout,
// a size cap, and redirects followed by hand so that none leaves the site.

export interface FetchLimits {
  fetch: typeof fetch;
  timeoutMs: number;
  maxBytes: number;
  userAgent: string;
  /** The caller's: stops every request, and the read throws ABORTED. */
  signal?: AbortSignal;
}

export type Fetched =
  | { ok: true; url: string; contentType: string; text: string }
  | { ok: false; url: string; reason: string };

const MAX_REDIRECTS = 5;

/**
 * Fetches `url` as text. Redirects are followed only within `origin`: the
 * request to another site is never made. Failures are values, not
 * exceptions, so one bad page doesn't stop the others.
 */
export async function fetchText(
  url: string,
  origin: string,
  accept: string,
  limits: FetchLimits,
): Promise<Fetched> {
  if (limits.signal?.aborted) throw abortedError();
  let current = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await limits.fetch(current, {
        redirect: "manual",
        headers: { accept, "user-agent": limits.userAgent },
        signal:
          limits.signal === undefined
            ? AbortSignal.timeout(limits.timeoutMs)
            : AbortSignal.any([AbortSignal.timeout(limits.timeoutMs), limits.signal]),
      });

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        const next = absolute(response.headers.get("location"), current);
        if (next === undefined) {
          return { ok: false, url, reason: `HTTP ${response.status} without a usable Location` };
        }
        if (new URL(next).origin !== origin) {
          return { ok: false, url, reason: `redirects to another site (${next})` };
        }
        current = next;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        return { ok: false, url, reason: `HTTP ${response.status}` };
      }

      const text = await readCapped(response, limits.maxBytes);
      if (text === undefined) {
        return { ok: false, url, reason: `larger than ${formatBytes(limits.maxBytes)}` };
      }
      return {
        ok: true,
        url: current,
        contentType: (response.headers.get("content-type") ?? "").toLowerCase(),
        text,
      };
    }
    return { ok: false, url, reason: `more than ${MAX_REDIRECTS} redirects` };
  } catch (error) {
    if (limits.signal?.aborted) throw abortedError();
    return { ok: false, url, reason: describe(error, limits.timeoutMs) };
  }
}

/** The body as UTF-8, or undefined once it passes `maxBytes` (the rest is never read). */
async function readCapped(response: Response, maxBytes: number): Promise<string | undefined> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > maxBytes) {
    await response.body?.cancel();
    return undefined;
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function describe(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return `timed out after ${timeoutMs / 1000}s`;
  }
  if (error instanceof Error) {
    // Node's fetch says "fetch failed" and puts the reason (ENOTFOUND,
    // ECONNREFUSED, a certificate error) in `cause`.
    const cause = error.cause as { code?: unknown; message?: unknown } | undefined;
    const detail =
      typeof cause?.code === "string"
        ? cause.code
        : typeof cause?.message === "string"
          ? cause.message
          : undefined;
    return detail ? `${error.message} (${detail})` : error.message;
  }
  return String(error);
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.round(bytes / 1024)} KB`;
}

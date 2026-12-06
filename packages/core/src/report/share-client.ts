import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  SHARE_ID_PATTERN,
  ShakedownError,
  ShareApiErrorSchema,
  type ShareUploadResponse,
  ShareUploadResponseSchema,
} from "@shakedown-dev/schemas";
import { z } from "zod";
import { writeAtomic } from "../atomic-write.js";

// The client for the share service (ADR 0061, contract in ADR 0060): upload a
// share bundle, delete a share, and remember each upload's delete token.

/** The environment variable naming the share service, until it has a default. */
export const SHARE_URL_ENV = "SHAKEDOWN_SHARE_URL";

/** Uploads of a few MB: generous, so a slow connection still finishes. */
const UPLOAD_TIMEOUT_MS = 120_000;
const DELETE_TIMEOUT_MS = 30_000;

export type Fetch = typeof fetch;

/**
 * The share service's origin, from `--server` or SHAKEDOWN_SHARE_URL.
 *
 * Plain http only to this machine: a bundle and its delete token sent in the
 * clear to anywhere else could be read or changed on the way.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` when neither is set or the URL can't be used.
 */
export function resolveShareServer(
  flag: string | undefined,
  env: NodeJS.ProcessEnv,
  /** What to call `flag` in an error: where the address came from. */
  flagName = "--server",
): URL {
  const raw = flag ?? (env[SHARE_URL_ENV] === "" ? undefined : env[SHARE_URL_ENV]);
  const from = flag === undefined ? SHARE_URL_ENV : flagName;
  if (raw === undefined) {
    throw new ShakedownError("INVALID_ARGUMENT", "no share service is set", {
      hint: `Set ${SHARE_URL_ENV} to the share service's address, or pass --server <url>. To see what would be shared without uploading: shakedown share --dry-run`,
    });
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ShakedownError("INVALID_ARGUMENT", `${from} isn't a URL: ${raw}`, {
      hint: "Give the service's address, like https://share.example.com",
    });
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    throw new ShakedownError("INVALID_ARGUMENT", `${from} must use https: ${raw}`, {
      hint: "Plain http is allowed only for a service on this machine (localhost, 127.0.0.1, [::1]).",
    });
  }
  if (url.username !== "" || url.password !== "") {
    throw new ShakedownError("INVALID_ARGUMENT", `${from} must not carry a user name or password`, {
      hint: "Give the service's address only.",
    });
  }
  return new URL(url.origin);
}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export interface UploadOptions {
  server: URL;
  /** The bundle file's bytes, gzipped: exactly what `share --dry-run` wrote. */
  gzipped: Uint8Array;
  /** Add the share to the public index. */
  listed: boolean;
  fetch?: Fetch;
}

/**
 * Sends a share bundle.
 *
 * @throws ShakedownError `SHARE_FAILED` when the service can't be reached, refuses
 *   the bundle, or answers with something that isn't a share.
 */
export async function uploadShare(options: UploadOptions): Promise<ShareUploadResponse> {
  const doFetch = options.fetch ?? fetch;
  const url = new URL("/api/shares", options.server);
  if (options.listed) url.searchParams.set("listed", "true");
  const response = await send(options.server, () =>
    doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/gzip" },
      // A copy in a plain ArrayBuffer: the body type fetch accepts everywhere.
      body: new Uint8Array(options.gzipped),
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      redirect: "error",
    }),
  );
  if (response.status !== 201) throw await refusal(response, "upload");
  const body = await readJson(response);
  const parsed = ShareUploadResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new ShakedownError(
      "SHARE_FAILED",
      `${options.server.origin} answered the upload with something that isn't a share`,
      {
        hint: "Check that the address is a Shakedown share service.",
      },
    );
  }
  // The link must point back at the service that was asked: a page anywhere
  // else isn't the share that was just made.
  if (new URL(parsed.data.url).origin !== options.server.origin) {
    throw new ShakedownError(
      "SHARE_FAILED",
      `the share service gave a link on another site: ${parsed.data.url}`,
      {
        hint: "Check that the address is a Shakedown share service.",
      },
    );
  }
  return parsed.data;
}

export interface DeleteOptions {
  server: URL;
  id: string;
  token: string;
  fetch?: Fetch;
}

/**
 * Deletes a share. A share that's already gone counts as deleted: the outcome
 * the user asked for holds either way.
 *
 * @returns whether this call removed it (false: it was already gone).
 * @throws ShakedownError `SHARE_FAILED` for a wrong token, or a service that can't be reached.
 */
export async function deleteShare(options: DeleteOptions): Promise<boolean> {
  const doFetch = options.fetch ?? fetch;
  const response = await send(options.server, () =>
    doFetch(new URL(`/api/shares/${options.id}`, options.server), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${options.token}` },
      signal: AbortSignal.timeout(DELETE_TIMEOUT_MS),
      redirect: "error",
    }),
  );
  if (response.status === 204) return true;
  if (response.status === 404) return false;
  throw await refusal(response, "delete");
}

async function send(server: URL, request: () => Promise<Response>): Promise<Response> {
  try {
    return await request();
  } catch (cause) {
    const timedOut = cause instanceof DOMException && cause.name === "TimeoutError";
    throw new ShakedownError(
      "SHARE_FAILED",
      timedOut
        ? `${server.origin} didn't answer in time`
        : `can't reach the share service at ${server.origin}`,
      { hint: "Check the address and your connection, then try again.", cause },
    );
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** Hints for the service's own error codes; the message comes from the service. */
const HINTS: Record<string, string> = {
  INVALID_BUNDLE:
    "The service may not know this version of Shakedown's bundle yet. Update Shakedown, or report it if you're on the newest.",
  TOO_LARGE: "The bundle is over the service's size limit. Share a check with fewer runs.",
  RATE_LIMITED: "Too many uploads from this address. Wait a minute and try again.",
  WRONG_TOKEN:
    "That isn't this share's delete token. Check it, or pass --token with the one printed when it was shared.",
};

/** A ShakedownError for a non-success answer, carrying the service's own message when it sent one. */
async function refusal(response: Response, what: "upload" | "delete"): Promise<ShakedownError> {
  const parsed = ShareApiErrorSchema.safeParse(await readJson(response));
  if (!parsed.success) {
    return new ShakedownError(
      "SHARE_FAILED",
      `the share service refused the ${what} (HTTP ${response.status})`,
      {
        hint: "Check that the address is a Shakedown share service, then try again.",
      },
    );
  }
  const { code, message } = parsed.data.error;
  const hint = HINTS[code] ?? parsed.data.error.hint ?? "Try again later.";
  // The service's text is shown as data: one line, bounded.
  const said = message.replace(/\s+/g, " ").slice(0, 300);
  return new ShakedownError(
    "SHARE_FAILED",
    `the share service refused the ${what}: ${said} (${code})`,
    { hint },
  );
}

// What's kept of each upload, so `shakedown unshare` can delete it later.

export const SavedUploadSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.string().regex(SHARE_ID_PATTERN),
  url: z.string(),
  /** The service's origin. */
  server: z.string(),
  deleteToken: z.string(),
  listed: z.boolean(),
  checkId: z.string(),
  uploadedAt: z.iso.datetime(),
});
export type SavedUpload = z.infer<typeof SavedUploadSchema>;

function uploadsDir(outDir: string): string {
  return join(outDir, "shares", "uploads");
}

/** Saves the record as `<outDir>/shares/uploads/<id>.json`, readable only by this user. */
export function saveUpload(outDir: string, upload: SavedUpload): string {
  const dir = uploadsDir(outDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${upload.id}.json`);
  writeAtomic(path, `${JSON.stringify(SavedUploadSchema.parse(upload), null, 2)}\n`);
  return path;
}

/** The saved record for a share, or `undefined` if there's none (or it can't be read). */
export function readUpload(outDir: string, id: string): SavedUpload | undefined {
  if (!SHARE_ID_PATTERN.test(id)) return undefined;
  const path = join(uploadsDir(outDir), `${id}.json`);
  if (!existsSync(path)) return undefined;
  try {
    const parsed = SavedUploadSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function removeUpload(outDir: string, id: string): void {
  if (!SHARE_ID_PATTERN.test(id)) return;
  rmSync(join(uploadsDir(outDir), `${id}.json`), { force: true });
}

/**
 * The share id in what the user typed: the id itself, or a share link
 * (`…/s/<id>/`, with or without the rest of the path).
 *
 * @throws ShakedownError `INVALID_ARGUMENT` when neither is there.
 */
export function shareIdFrom(input: string): string {
  const text = input.trim();
  if (SHARE_ID_PATTERN.test(text)) return text;
  let path: string | undefined;
  try {
    path = new URL(text).pathname;
  } catch {
    path = undefined;
  }
  const id = path?.match(/^\/s\/([^/]+)/)?.[1];
  if (id !== undefined && SHARE_ID_PATTERN.test(id)) return id;
  throw new ShakedownError("INVALID_ARGUMENT", `not a share id or link: ${input}`, {
    hint: "Give the id (26 letters and digits) or the link `shakedown share` printed.",
  });
}

import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import {
  listReports,
  readReport,
  readRunDetail,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedown-dev/core";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { jsonError } from "../json.js";

// The local server behind `shakedown view` (ADR 0050): a read-only JSON API
// over the files in `.shakedown/`, on 127.0.0.1 only. The dashboard (step 4.4)
// is served from here too.
//
// The API:
//   GET /api/reports              every check, newest first
//   GET /api/reports/:checkId     one check's report bundle
//   GET /api/runs/:runId          everything saved for one run

/** The server answers only on loopback. */
export const VIEW_HOST = "127.0.0.1";

/**
 * Headers on every answer. The data is local and private: never cached, never
 * framed, never read by another origin, never sniffed into another type.
 */
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

/**
 * The app, without a socket: tests call `app.request()`. `hosts()` gives the
 * Host headers to answer, which are known once the server has a port.
 */
export function createViewApp(outDir: string, hosts: () => readonly string[]): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value);
    // A web page on another site could make the browser resolve its own
    // hostname to 127.0.0.1 (DNS rebinding) and read the answers as its own.
    // Its requests carry its hostname in Host, so only ours are answered.
    const host = c.req.header("host") ?? "";
    if (!hosts().includes(host)) {
      return c.text(
        `Shakedown's dashboard only answers at http://${hosts()[0] ?? VIEW_HOST}/\n`,
        403,
      );
    }
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      return c.json(
        failure(
          new ShakedownError("INVALID_ARGUMENT", "the dashboard is read-only", {
            hint: "Only GET requests are answered. Change what's saved with the shakedown commands.",
          }),
        ),
        405,
      );
    }
    await next();
  });

  app.get("/api/reports", (c) =>
    c.json({ schemaVersion: SCHEMA_VERSION, reports: listReports(outDir) }),
  );
  app.get("/api/reports/:checkId", (c) => c.json(readReport(outDir, c.req.param("checkId"))));
  app.get("/api/runs/:runId", (c) => c.json(readRunDetail(outDir, c.req.param("runId"))));
  app.get("/api/*", (c) =>
    c.json(
      failure(
        new ShakedownError("INVALID_ARGUMENT", `no such endpoint: ${c.req.path}`, {
          hint: "The API has /api/reports, /api/reports/<checkId> and /api/runs/<runId>.",
        }),
      ),
      404,
    ),
  );
  app.get("/", (c) => c.html(PLACEHOLDER));

  app.onError((error, c) => c.json(failure(error), statusFor(error)));
  return app;
}

/** Not found: a check or run that isn't there. Unreadable: a damaged file. Anything else: a bug. */
function statusFor(error: unknown): ContentfulStatusCode {
  if (error instanceof ShakedownError && error.code === "INVALID_ARGUMENT") return 404;
  return 500;
}

function failure(error: unknown) {
  return { schemaVersion: SCHEMA_VERSION, ok: false, error: jsonError(error) };
}

const PLACEHOLDER = `<!doctype html>
<meta charset="utf-8">
<title>Shakedown</title>
<body style="background:#111;color:#ddd;font:14px/1.5 ui-monospace,monospace;padding:2rem">
<p>Shakedown's dashboard isn't built into this copy yet.</p>
<p>The data is here: <a style="color:#f55" href="/api/reports">/api/reports</a></p>
`;

export interface ViewServer {
  url: string;
  /** The address it's bound to, as the OS reports it: always 127.0.0.1. */
  address: string;
  close: () => Promise<void>;
}

/**
 * Starts the server on 127.0.0.1. Port 0 picks a free one.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` when the port is taken
 */
export async function startViewServer(options: {
  outDir: string;
  port: number;
}): Promise<ViewServer> {
  let port = options.port;
  let address = "";
  const app = createViewApp(options.outDir, () => [`${VIEW_HOST}:${port}`, `localhost:${port}`]);
  const server = serve({ fetch: app.fetch, hostname: VIEW_HOST, port: options.port });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => {
      ({ port, address } = server.address() as AddressInfo);
      resolve();
    });
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new ShakedownError("INVALID_ARGUMENT", `port ${options.port} is already in use`, {
              hint: "Pick another --port, or leave it out to use a free one.",
              cause: error,
            })
          : error,
      );
    });
  });
  return {
    url: `http://${VIEW_HOST}:${port}/`,
    address,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        // Browsers keep connections open; without this, close() waits for them.
        if ("closeAllConnections" in server) server.closeAllConnections();
      }),
  };
}

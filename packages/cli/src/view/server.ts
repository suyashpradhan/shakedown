import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import {
  listReports,
  readReport,
  readRunDetail,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedownhq/core";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { jsonError } from "../json.js";

// The local server behind `shakedown view` (ADR 0050): a read-only JSON API
// over the files in `.shakedown/`, on 127.0.0.1 only, and the dashboard's
// built files (ADR 0051).
//
// The API:
//   GET /api/reports              every check, newest first
//   GET /api/reports/:checkId     one check's report bundle
//   GET /api/runs/:runId          everything saved for one run
//
// Any other path is the dashboard: one of its built files, or index.html for
// the dashboard's own routes (`/checks/<id>/tasks`), so a reload works.
//
// With `--share <file>` it shows one share bundle instead, as a share page
// would (ADR 0059): no API, the bundle at /bundle.json, and index.html naming
// it in a meta tag, which switches the dashboard to share mode.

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
  // The pages show text from recorded traffic and agent output. React escapes
  // it, and this stops anything that slipped through from running: scripts and
  // styles only from our own files, no inline ones, no requests elsewhere.
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

/** What the server shows: the checks in an output folder, one share bundle, or the standalone demo. */
export type ViewData = { outDir: string } | { share: string } | { demo: true };

/** Where a share bundle is served, and the meta tag that names it (the dashboard's `SHARE_META`). */
export const SHARE_PATH = "/bundle.json";
const SHARE_META = `<meta name="shakedown-share" content="${SHARE_PATH}" />`;

/** Where `pnpm build` puts the dashboard: `cli/dist/dashboard`, beside `dist/view/`. */
export const DASHBOARD_DIR = fileURLToPath(new URL("../dashboard/", import.meta.url));

/** A built file of the dashboard, read once at start. */
export interface DashboardFile {
  body: Uint8Array<ArrayBuffer>;
  type: string;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

/**
 * Reads every file of the built dashboard into memory, keyed by its URL path
 * (`/index.html`, `/assets/index-<hash>.js`). Only these exact paths are ever
 * served, so no request path is joined onto the disk. Null when it isn't built.
 */
export function loadDashboard(dir: string): Map<string, DashboardFile> | null {
  if (!existsSync(join(dir, "index.html"))) return null;
  const files = new Map<string, DashboardFile>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const type = CONTENT_TYPES[extname(entry.name)];
    if (!type) continue;
    files.set(`/${relative(dir, path).split(sep).join("/")}`, {
      body: new Uint8Array(readFileSync(path)),
      type,
    });
  }
  return files;
}

/**
 * The app, without a socket: tests call `app.request()`. `hosts()` gives the
 * Host headers to answer, which are known once the server has a port.
 */
export function createViewApp(
  data: ViewData,
  hosts: () => readonly string[],
  files: ReadonlyMap<string, DashboardFile> | null = null,
): Hono {
  const app = new Hono();
  const dashboard = files && "share" in data ? withShareMeta(files) : files;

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

  if ("outDir" in data) {
    const { outDir } = data;
    app.get("/api/reports", (c) =>
      c.json({ schemaVersion: SCHEMA_VERSION, reports: listReports(outDir) }),
    );
    app.get("/api/reports/:checkId", (c) => c.json(readReport(outDir, c.req.param("checkId"))));
    app.get("/api/runs/:runId", (c) => c.json(readRunDetail(outDir, c.req.param("runId"))));
  } else if ("share" in data) {
    // Nothing from `.shakedown/` is served: only the bundle, as a share page has.
    const { share } = data;
    app.get(SHARE_PATH, (c) => c.body(share, 200, { "Content-Type": "application/json" }));
  }
  app.get("/api/*", (c) =>
    c.json(
      failure(
        new ShakedownError("INVALID_ARGUMENT", `no such endpoint: ${c.req.path}`, {
          hint:
            "outDir" in data
              ? "The API has /api/reports, /api/reports/<checkId> and /api/runs/<runId>."
              : "demo" in data
                ? "The recorded demo has no API."
                : `A shared report has no API: its data is ${SHARE_PATH}.`,
        }),
      ),
      404,
    ),
  );
  app.get("*", (c) => {
    if (!dashboard) return c.html(placeholder(data), c.req.path === "/" ? 200 : 404);
    const file = dashboard.get(c.req.path);
    if (file) return c.body(file.body, 200, { "Content-Type": file.type });
    // Chrome requests a favicon even when the page has none.
    if (c.req.path === "/favicon.ico") return c.body(null, 204);
    // A missing script or stylesheet must not get index.html in its place.
    if (extname(c.req.path) !== "") return c.text("Not found\n", 404);
    const index = dashboard.get("/index.html");
    if (!index) return c.text("Not found\n", 404);
    return c.body(index.body, 200, { "Content-Type": index.type });
  });

  app.onError((error, c) => c.json(failure(error), statusFor(error)));
  return app;
}

/**
 * 404 for a check or run that isn't there. 500 for the rest: a damaged file
 * (`RUN_UNREADABLE`) or a bug; the body's error code tells them apart.
 */
function statusFor(error: unknown): ContentfulStatusCode {
  if (error instanceof ShakedownError && error.code === "INVALID_ARGUMENT") return 404;
  return 500;
}

function failure(error: unknown) {
  return { schemaVersion: SCHEMA_VERSION, ok: false, error: jsonError(error) };
}

/**
 * The dashboard's files with index.html naming the share bundle, which puts
 * the dashboard in share mode.
 */
function withShareMeta(
  files: ReadonlyMap<string, DashboardFile>,
): ReadonlyMap<string, DashboardFile> {
  const index = files.get("/index.html");
  if (!index) return files;
  const html = new TextDecoder().decode(index.body);
  if (!html.includes("</head>")) {
    throw new ShakedownError("INTERNAL", "the built dashboard's index.html has no </head>");
  }
  const body = new TextEncoder().encode(html.replace("</head>", `  ${SHARE_META}\n  </head>`));
  return new Map([...files, ["/index.html", { ...index, body: new Uint8Array(body) }]]);
}

/** Only in a source checkout before `pnpm build`: the published package always has the dashboard. */
function placeholder(data: ViewData): string {
  if ("demo" in data) return "<p>Shakedown demo assets are missing. Reinstall the package.</p>";
  const where = "outDir" in data ? "/api/reports" : SHARE_PATH;
  return `<!doctype html>
<meta charset="utf-8">
<title>Shakedown</title>
<p>Shakedown's dashboard isn't built in this copy. Run <code>pnpm build</code>, then start <code>shakedown view</code> again.</p>
<p>The data is here: <a href="${where}">${where}</a></p>
`;
}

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
export async function startViewServer(
  options: ViewData & {
    port: number;
    /** The built dashboard's folder. Default: the one built into this package. */
    dashboardDir?: string;
  },
): Promise<ViewServer> {
  let port = options.port;
  let address = "";
  const app = createViewApp(
    options,
    () => [`${VIEW_HOST}:${port}`, `localhost:${port}`],
    loadDashboard(
      "demo" in options
        ? fileURLToPath(new URL("../../demo/", import.meta.url))
        : (options.dashboardDir ?? DASHBOARD_DIR),
    ),
  );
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

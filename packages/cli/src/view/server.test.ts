import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildShareBundle,
  type CheckSession,
  type LoadedConfig,
  SCHEMA_VERSION,
  ShakedownConfigSchema,
  writeShareBundle,
} from "@shakedownhq/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import { createViewApp, loadDashboard, SHARE_PATH, startViewServer } from "./server.js";

const HOST = "127.0.0.1:4000";
const CHECK = "20261205-110000-esim-test-bb22";

let out: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "shakedown-view-"));
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

function app() {
  return createViewApp({ outDir: out }, () => [HOST, "localhost:4000"]);
}

function get(path: string, headers: Record<string, string> = { host: HOST }) {
  return app().request(`http://${HOST}${path}`, { headers });
}

/** A check folder whose check.json is only as complete as the listing needs. */
function damagedCheck(): void {
  const dir = join(out, "checks", CHECK);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "check.json"), "{}");
}

describe("the view API", () => {
  it("lists the checks", async () => {
    damagedCheck();
    const res = await get("/api/reports");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reports: Array<{ checkId: string; problem?: string }> };
    expect(body.reports.map((r) => r.checkId)).toEqual([CHECK]);
    expect(body.reports[0]?.problem).toMatch(/check\.json/);
  });

  it("answers a check or run that isn't there with 404 and the error, hint included", async () => {
    const res = await get(`/api/reports/${CHECK}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      ok: false,
      error: { code: "INVALID_ARGUMENT", hint: "Run a check first: shakedown check <url>" },
    });
    expect((await get("/api/runs/..%2F..%2Fetc")).status).toBe(404);
    expect((await get("/api/nothing")).status).toBe(404);
  });

  it("answers a damaged check.json with 500 and what to do", async () => {
    damagedCheck();
    const res = await get(`/api/reports/${CHECK}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: "RUN_UNREADABLE" } });
  });

  it("only answers requests addressed to itself, so a page on another site can't read it", async () => {
    // DNS rebinding: the browser connects to 127.0.0.1 but sends the attacker's host name.
    const res = await get("/api/reports", { host: "attacker.example:4000" });
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("reports");
    expect((await get("/api/reports", { host: "localhost:4000" })).status).toBe(200);
    expect((await get("/api/reports", { host: "127.0.0.1:4001" })).status).toBe(403);
  });

  it("is read-only, never cached, framed or shared with other origins", async () => {
    const post = await app().request(`http://${HOST}/api/reports`, {
      method: "POST",
      headers: { host: HOST },
    });
    expect(post.status).toBe(405);
    const res = await get("/api/reports");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("the dashboard's files", () => {
  /** A built dashboard as Vite lays it out. */
  function built(): string {
    const dir = join(out, "dashboard");
    mkdirSync(join(dir, "assets"), { recursive: true });
    writeFileSync(
      join(dir, "index.html"),
      '<!doctype html><script src="/assets/app-1a2b.js"></script>',
    );
    writeFileSync(join(dir, "assets", "app-1a2b.js"), "console.log(1)");
    writeFileSync(join(dir, "assets", "notes.txt"), "not served");
    return dir;
  }

  function withDashboard(path: string) {
    const files = loadDashboard(built());
    return createViewApp({ outDir: out }, () => [HOST], files).request(`http://${HOST}${path}`, {
      headers: { host: HOST },
    });
  }

  it("reads the built files, keyed by the path they're served at", () => {
    expect([...(loadDashboard(built())?.keys() ?? [])].sort()).toEqual([
      "/assets/app-1a2b.js",
      "/index.html",
    ]);
    expect(loadDashboard(join(out, "nowhere"))).toBeNull();
  });

  it("serves its files, and index.html for its own pages so a reload works", async () => {
    const script = await withDashboard("/assets/app-1a2b.js");
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await script.text()).toBe("console.log(1)");
    for (const page of ["/", "/checks/20261205-110000-esim-test-bb22/tasks"]) {
      const res = await withDashboard(page);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await res.text()).toContain("/assets/app-1a2b.js");
    }
  });

  it("never answers a missing file with the page, nor reads past its own files", async () => {
    // A missing script that got index.html would fail in the browser with a confusing error.
    expect((await withDashboard("/assets/app-old.js")).status).toBe(404);
    expect((await withDashboard("/assets/notes.txt")).status).toBe(404);
    expect((await withDashboard("/assets/..%2F..%2Fcheck.json")).status).toBe(404);
    expect((await withDashboard("/api/nothing")).headers.get("content-type")).toMatch(/json/);
  });

  it("forbids inline scripts and styles, and requests to other sites", async () => {
    const csp = (await withDashboard("/")).headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("style-src 'self';");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
  });

  it("says how to build it when this copy has none", async () => {
    const home = await get("/");
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("Run <code>pnpm build</code>");
    expect((await get("/checks/x")).status).toBe(404);
  });
});

describe("a share bundle", () => {
  const BUNDLE = '{"kind":"shakedown-share"}';
  const META = `<meta name="shakedown-share" content="${SHARE_PATH}" />`;

  /** A built dashboard whose index.html has a head, as Vite's does. */
  function built(
    html = '<!doctype html><html><head><script src="/assets/a.js"></script></head><body></body></html>',
  ) {
    const dir = join(out, "dashboard");
    mkdirSync(join(dir, "assets"), { recursive: true });
    writeFileSync(join(dir, "index.html"), html);
    writeFileSync(join(dir, "assets", "a.js"), "console.log(1)");
    return loadDashboard(dir);
  }

  function shareGet(path: string, files = built()) {
    return createViewApp({ share: BUNDLE }, () => [HOST], files).request(`http://${HOST}${path}`, {
      headers: { host: HOST },
    });
  }

  it("serves the bundle as JSON at /bundle.json", async () => {
    const res = await shareGet("/bundle.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.text()).toBe(BUNDLE);
  });

  it("names the bundle in index.html, on every page, so the dashboard shows it as a share page", async () => {
    for (const page of ["/", "/index.html", "/checks/x/tasks"]) {
      const html = await (await shareGet(page)).text();
      expect(html, page).toContain(`${META}\n  </head>`);
      expect(html).toContain('<script src="/assets/a.js">');
    }
    // The local dashboard's page doesn't.
    const local = createViewApp({ outDir: out }, () => [HOST], built());
    const html = await (await local.request(`http://${HOST}/`, { headers: { host: HOST } })).text();
    expect(html).not.toContain("shakedown-share");
  });

  it("has no API, so nothing else in .shakedown is served", async () => {
    const res = await shareGet("/api/reports");
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      error: { hint: "A shared report has no API: its data is /bundle.json." },
    });
  });

  it("refuses to start with a dashboard whose index.html has no head to name the bundle in", () => {
    expect(() => createViewApp({ share: BUNDLE }, () => [HOST], built("<p>no head</p>"))).toThrow(
      expect.objectContaining({ code: "INTERNAL" }),
    );
  });
});

describe("startViewServer", () => {
  it("listens on 127.0.0.1 on a free port, answers its own address, and closes", async () => {
    const dashboardDir = join(out, "dashboard");
    mkdirSync(dashboardDir);
    writeFileSync(join(dashboardDir, "index.html"), "<title>the dashboard</title>");
    const server = await startViewServer({ outDir: out, port: 0, dashboardDir });
    expect(await (await fetch(server.url)).text()).toBe("<title>the dashboard</title>");
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    // Bound to loopback only: not reachable from another machine on the network.
    expect(server.address).toBe("127.0.0.1");
    const res = await fetch(`${server.url}api/reports`);
    expect(res.status).toBe(200);
    await server.close();
    await expect(fetch(`${server.url}api/reports`)).rejects.toThrow();
  });

  it("says when the port is taken, and what to do", async () => {
    const first = await startViewServer({ outDir: out, port: 0 });
    const port = Number(new URL(first.url).port);
    try {
      await expect(startViewServer({ outDir: out, port })).rejects.toMatchObject({
        code: "INVALID_ARGUMENT",
        message: `port ${port} is already in use`,
        hint: "Pick another --port, or leave it out to use a free one.",
      });
    } finally {
      await first.close();
    }
  });
});

describe("shakedown view", () => {
  function harness(overrides: Partial<CliDeps> = {}) {
    let stdout = "";
    let stderr = "";
    const opened: string[] = [];
    const seen: number[] = [];
    const loaded: LoadedConfig = {
      path: join(out, "shakedown.config.ts"),
      config: ShakedownConfigSchema.parse({
        models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
      }),
      paths: { tasksDir: join(out, "tasks"), outDir: out },
      hash: "c".repeat(64),
    };
    const deps: CliDeps = {
      ...defaultDeps,
      loadConfigOrDefaults: async () => ({ ...loaded, fromFile: false }),
      openBrowser: async (url) => {
        opened.push(url);
        return true;
      },
      // Stands in for Ctrl+C: asks the running server for the list first.
      waitForStop: async () => {
        const url = /Dashboard: (\S+)/.exec(stdout)?.[1] ?? "";
        seen.push((await fetch(`${url}api/reports`)).status);
      },
      ...overrides,
    };
    const io = {
      stdout: (t: string) => {
        stdout += t;
      },
      stderr: (t: string) => {
        stderr += t;
      },
    };
    return { deps, io, opened, seen, out: () => stdout, err: () => stderr };
  }

  it("serves the demo alone without reading the project or exposing saved runs", async () => {
    const h = harness({
      loadConfigOrDefaults: async () => {
        throw new Error("unexpected config");
      },
      waitForStop: async () => {
        const base = /Recorded demo: (\S+)/.exec(h.out())?.[1] ?? "";
        const page = await fetch(base);
        expect(await page.text()).toContain("All four runs passed");
        for (const path of ["demo.css", "demo.js"]) {
          expect((await fetch(base + path)).status).toBe(200);
        }
        expect((await fetch(`${base}favicon.ico`)).status).toBe(204);
        expect((await fetch(`${base}api/reports`)).status).toBe(404);
        expect((await fetch(`${base}bundle.json`)).status).toBe(404);
      },
    });
    expect(await run(["node", "shakedown", "demo", "--no-open"], h.io, h.deps)).toBe(0);
    expect(h.opened).toEqual([]);
    expect(h.err()).toContain("No model calls");
  });

  it("prints the recorded example as JSON without opening a browser or binding a port", async () => {
    const h = harness({
      startViewServer: async () => {
        throw new Error("unexpected server");
      },
    });
    expect(await run(["node", "shakedown", "demo", "--json"], h.io, h.deps)).toBe(0);
    expect(JSON.parse(h.out())).toMatchObject({
      command: "demo",
      recorded: true,
      check: { runs: 4, workedAround: 4 },
      experiment: { baseline: { passed: 1, runs: 7 }, fix: { passed: 6, runs: 7 } },
    });
    expect(h.opened).toEqual([]);
  });

  it("serves the dashboard until stopped, opens the browser, and exits 0", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "view"], h.io, h.deps)).toBe(ExitCode.Success);
    expect(h.out()).toMatch(/^Dashboard: http:\/\/127\.0\.0\.1:\d+\/\n$/);
    expect(h.seen).toEqual([200]);
    // Stopped means closed: the address no longer answers.
    await expect(fetch(`${h.out().slice("Dashboard: ".length, -1)}api/reports`)).rejects.toThrow();
    expect(h.opened).toEqual([h.out().slice("Dashboard: ".length, -1)]);
    expect(h.err()).toContain("0 checks · Ctrl+C to stop");
    expect(h.err()).toContain("No checks yet. Run one in another terminal: shakedown check <url>");
  });

  it("with --no-open only prints the address, and says so when no browser opens", async () => {
    const quiet = harness();
    await run(["node", "shakedown", "view", "--no-open"], quiet.io, quiet.deps);
    expect(quiet.opened).toEqual([]);
    const headless = harness({ openBrowser: async () => false });
    await run(["node", "shakedown", "view"], headless.io, headless.deps);
    expect(headless.err()).toContain(
      "Couldn't open a browser here: open the address above yourself.",
    );
  });

  /** A share bundle written as `shakedown share --dry-run` would. */
  function writeShare(): string {
    const dir = join(out, "checks", CHECK);
    mkdirSync(dir, { recursive: true });
    const check: CheckSession = {
      schemaVersion: SCHEMA_VERSION,
      checkId: CHECK,
      startUrl: "https://esim.test/developers",
      startedAt: "2026-12-05T11:00:00.000Z",
      endedAt: "2026-12-05T11:30:00.000Z",
      generationId: "20261205-100000-esim-test-gg11",
      tasksRequested: 1,
      tasksAccepted: 0,
      models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
      repeats: 1,
      judge: false,
      budgetUsd: 5,
      costUsd: { generation: 0, agents: 0, judge: 0, total: 0 },
      runs: [],
      tasks: [],
      passRate: null,
      docsPagesRead: null,
      passedWithoutDocs: 0,
      skippedRuns: 0,
    };
    writeFileSync(join(dir, "check.json"), JSON.stringify(check));
    return writeShareBundle(out, buildShareBundle({ outDir: out, checkId: CHECK, secrets: [] }))
      .path;
  }

  it("--share shows one bundle as its share page would, reading no config", async () => {
    const file = writeShare();
    const served: unknown[] = [];
    const h = harness({
      loadConfigOrDefaults: async () => {
        throw new Error("--share must not read a config");
      },
      waitForStop: async () => {
        const url = /preview: (\S+)/.exec(h.out())?.[1] ?? "";
        served.push(await (await fetch(`${url}bundle.json`)).json());
        served.push((await fetch(`${url}api/reports`)).status);
      },
    });
    expect(
      await run(["node", "shakedown", "view", "--share", file, "--no-open"], h.io, h.deps),
    ).toBe(ExitCode.Success);
    expect(h.out()).toMatch(/^Shared report preview: http:\/\/127\.0\.0\.1:\d+\/\n$/);
    expect(h.err()).toContain("as its share page would · nothing is uploaded · Ctrl+C to stop");
    expect(served[0]).toMatchObject({ kind: "shakedown-share", report: { checkId: CHECK } });
    expect(served[1]).toBe(404);
  });

  it("--share refuses a file that isn't there, or isn't a share bundle, and --config with it", async () => {
    const missing = harness();
    expect(
      await run(
        ["node", "shakedown", "view", "--share", join(out, "nope.json")],
        missing.io,
        missing.deps,
      ),
    ).toBe(ExitCode.UsageOrConfigError);
    expect(missing.err()).toContain(`there's no file at ${join(out, "nope.json")}`);
    expect(missing.err()).toContain("shakedown share --dry-run");

    writeFileSync(join(out, "other.json"), '{"schemaVersion":1,"reports":[]}');
    const other = harness();
    expect(
      await run(
        ["node", "shakedown", "view", "--share", join(out, "other.json")],
        other.io,
        other.deps,
      ),
    ).toBe(ExitCode.UsageOrConfigError);
    expect(other.err()).toContain("isn't a share bundle this version of Shakedown can read");

    const both = harness();
    expect(
      await run(
        ["node", "shakedown", "view", "--share", writeShare(), "-c", "x.ts"],
        both.io,
        both.deps,
      ),
    ).toBe(ExitCode.UsageOrConfigError);
    expect(both.err()).toContain("leave out --config");
  });

  it("refuses a port that isn't one", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "view", "--port", "80000"], h.io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(h.err()).toContain("--port must be a whole number from 1 to 65535");
  });
});

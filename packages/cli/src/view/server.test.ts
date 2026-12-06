import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LoadedConfig, ShakedownConfigSchema } from "@shakedown-dev/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import { createViewApp, loadDashboard, startViewServer } from "./server.js";

const HOST = "127.0.0.1:4000";
const CHECK = "20261205-110000-esim-test-bb22";

let out: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "shakedown-view-"));
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

function app() {
  return createViewApp(out, () => [HOST, "localhost:4000"]);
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
    return createViewApp(out, () => [HOST], files).request(`http://${HOST}${path}`, {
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

  it("refuses a port that isn't one", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "view", "--port", "80000"], h.io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(h.err()).toContain("--port must be a whole number from 1 to 65535");
  });
});

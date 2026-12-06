import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  type CheckSession,
  type LoadedConfig,
  SCHEMA_VERSION,
  ShakedownConfigSchema,
} from "@shakedown-dev/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";

const CHECK = "20261205-110000-esim-test-bb22";
const ENV_VALUE = "fake_value_from_dotenv_123";

let project: string;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "shakedown-share-cli-"));
  const dir = join(project, ".shakedown", "checks", CHECK);
  mkdirSync(dir, { recursive: true });
  const check: CheckSession = {
    schemaVersion: SCHEMA_VERSION,
    checkId: CHECK,
    // The docs URL carries the .env value, so the command must have read .env to redact it.
    startUrl: `https://esim.test/developers?token=${ENV_VALUE}`,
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
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

/** One request the fake share service saw. */
interface Seen {
  method: string;
  url: string;
  headers: Headers;
  body: Uint8Array | undefined;
}

const SHARE_ID = "abcdefghijklmnopqrstuvwxyz";
const SERVER = "http://127.0.0.1:8799";
const TOKEN = `sd_del_${"t".repeat(43)}`;

/** A share service that answers every request with `answer`. */
function fakeService(answer: (seen: Seen) => Response) {
  const seen: Seen[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request: Seen = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: new Headers(init?.headers),
      body: init?.body instanceof Uint8Array ? init.body : undefined,
    };
    seen.push(request);
    return answer(request);
  };
  return { fetch, seen };
}

function created(listed = false): Response {
  return Response.json(
    {
      schemaVersion: 1,
      ok: true,
      id: SHARE_ID,
      url: `${SERVER}/s/${SHARE_ID}/`,
      deleteToken: TOKEN,
      listed,
      bytes: 100,
      packedBytes: 50,
    },
    { status: 201 },
  );
}

function refused(status: number, code: string, message: string): Response {
  return Response.json({ schemaVersion: 1, ok: false, error: { code, message } }, { status });
}

function harness(
  options: { interactive?: boolean; answers?: string[]; answer?: (seen: Seen) => Response } = {},
) {
  let out = "";
  let err = "";
  const loaded: LoadedConfig = {
    path: join(project, "shakedown.config.ts"),
    config: ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    }),
    paths: { tasksDir: join(project, "tasks"), outDir: join(project, ".shakedown") },
    hash: "c".repeat(64),
  };
  const envDirs: string[] = [];
  const questions: string[] = [];
  const answers = [...(options.answers ?? [])];
  const service = fakeService(options.answer ?? (() => created()));
  const deps: CliDeps = {
    ...defaultDeps,
    fetch: service.fetch,
    openPrompt: () => ({
      ask: async (question) => {
        questions.push(question);
        return answers.shift();
      },
      close: () => {},
    }),
    loadConfigOrDefaults: async () => ({ ...loaded, fromFile: false }),
    readEnvFile: (dir) => {
      envDirs.push(dir);
      return { SOME_TOKEN: ENV_VALUE };
    },
  };
  const io = {
    interactive: options.interactive ?? false,
    stdout: (t: string) => {
      out += t;
    },
    stderr: (t: string) => {
      err += t;
    },
  };
  return { deps, io, envDirs, questions, seen: service.seen, out: () => out, err: () => err };
}

describe("shakedown share", () => {
  it("--dry-run writes the redacted bundle and says what's in it, uploading nothing", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "share", "--dry-run"], h.io, h.deps)).toBe(
      ExitCode.Success,
    );
    const path = join(project, ".shakedown", "shares", `${CHECK}.json`);
    const text = readFileSync(path, "utf8");
    expect(text).not.toContain(ENV_VALUE);
    expect(text).toContain("token=[secret SOME_TOKEN]");
    // .env is read from the config's folder.
    expect(h.envDirs).toEqual([project]);
    expect(h.out()).toContain(`Share bundle for ${CHECK}`);
    expect(h.out()).toContain("0 runs: 0 from the check");
    expect(h.out()).toContain(
      "Redacted: 1 known key · 0 tokens · 0 header values · 0 emails · 0 local paths",
    );
    expect(h.out()).toContain(
      "Left out: the bodies and headers of the agents' requests to their model provider",
    );
    expect(h.out()).toContain("Nothing was uploaded.");
  });

  it("prints the summary as JSON with --json", async () => {
    const h = harness();
    await run(["node", "shakedown", "share", CHECK, "--dry-run", "--json"], h.io, h.deps);
    const json = JSON.parse(h.out());
    expect(json).toMatchObject({
      command: "share",
      ok: true,
      dryRun: true,
      path: join(project, ".shakedown", "shares", `${CHECK}.json`),
      runs: 0,
      omitted: { modelTraffic: true, unreadableRuns: [] },
      redaction: { secret: 1 },
    });
    expect(json.gzipBytes).toBeLessThan(json.bytes);
  });
});

describe("shakedown share, uploading", () => {
  const sharePath = () => join(project, ".shakedown", "shares", `${CHECK}.json`);
  const savedPath = () => join(project, ".shakedown", "shares", "uploads", `${SHARE_ID}.json`);

  it("needs a share service, and says so before building anything", async () => {
    vi.stubEnv("SHAKEDOWN_SHARE_URL", "");
    try {
      const h = harness({ interactive: true, answers: ["y"] });
      expect(await run(["node", "shakedown", "share"], h.io, h.deps)).toBe(
        ExitCode.UsageOrConfigError,
      );
      expect(h.err()).toContain("no share service is set");
      expect(h.err()).toContain("SHAKEDOWN_SHARE_URL");
      expect(h.err()).toContain("shakedown share --dry-run");
      expect(existsSync(sharePath())).toBe(false);
      expect(h.seen).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads the service from SHAKEDOWN_SHARE_URL", async () => {
    vi.stubEnv("SHAKEDOWN_SHARE_URL", SERVER);
    try {
      const h = harness();
      expect(await run(["node", "shakedown", "share", "--yes"], h.io, h.deps)).toBe(
        ExitCode.Success,
      );
      expect(h.seen[0]?.url).toBe(`${SERVER}/api/shares`);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("won't upload without asking when there's no one to ask", async () => {
    const h = harness({ interactive: false });
    expect(await run(["node", "shakedown", "share", "--server", SERVER], h.io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(h.err()).toContain("--yes");
    expect(h.seen).toEqual([]);
  });

  it("asks first, and uploads nothing unless the answer is yes", async () => {
    const h = harness({ interactive: true, answers: [""] });
    expect(await run(["node", "shakedown", "share", "--server", SERVER], h.io, h.deps)).toBe(
      ExitCode.Success,
    );
    expect(h.questions).toEqual([
      `Upload it to ${SERVER}, unlisted: anyone with the link can read it? [y/N] `,
    ]);
    expect(h.seen).toEqual([]);
    expect(h.out()).toContain("Nothing was uploaded.");
    // The bundle is still written, to be read.
    expect(existsSync(sharePath())).toBe(true);
  });

  it("on yes, uploads exactly the bundle file, gzipped, and prints the link and token", async () => {
    const h = harness({ interactive: true, answers: ["y"] });
    expect(await run(["node", "shakedown", "share", "--server", SERVER], h.io, h.deps)).toBe(
      ExitCode.Success,
    );
    expect(h.seen).toHaveLength(1);
    const [request] = h.seen;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe(`${SERVER}/api/shares`);
    expect(request?.headers.get("content-type")).toBe("application/gzip");
    expect(gunzipSync(request?.body ?? new Uint8Array()).toString("utf8")).toBe(
      readFileSync(sharePath(), "utf8"),
    );
    expect(h.out()).toContain(`Shared: ${SERVER}/s/${SHARE_ID}/`);
    expect(h.out()).toContain(`Delete token: ${TOKEN}`);
    expect(h.out()).toContain(`shakedown unshare ${SHARE_ID}`);
    expect(h.out()).not.toContain("Nothing was uploaded.");
  });

  it("saves the token where only this user can read it", async () => {
    const h = harness({ interactive: true, answers: ["yes"] });
    await run(["node", "shakedown", "share", "--server", SERVER], h.io, h.deps);
    const saved = JSON.parse(readFileSync(savedPath(), "utf8"));
    expect(saved).toMatchObject({
      id: SHARE_ID,
      deleteToken: TOKEN,
      server: SERVER,
      checkId: CHECK,
      listed: false,
    });
    expect(statSync(savedPath()).mode & 0o777).toBe(0o600);
  });

  it("still prints the token, with a warning, when it can't be saved", async () => {
    // A file where the uploads folder should be: saving fails.
    mkdirSync(join(project, ".shakedown", "shares"), { recursive: true });
    writeFileSync(join(project, ".shakedown", "shares", "uploads"), "");
    const h = harness();
    expect(
      await run(["node", "shakedown", "share", "--server", SERVER, "--yes"], h.io, h.deps),
    ).toBe(ExitCode.Success);
    expect(h.err()).toContain("the delete token couldn't be saved");
    expect(h.out()).toContain(`Delete token: ${TOKEN}`);
    expect(h.out()).toContain("Not saved: copy it now");
  });

  it("--public asks for a listed share; --json reports the link and token", async () => {
    const h = harness({ answer: () => created(true) });
    expect(
      await run(
        ["node", "shakedown", "share", "--server", SERVER, "--yes", "--public", "--json"],
        h.io,
        h.deps,
      ),
    ).toBe(ExitCode.Success);
    expect(h.seen[0]?.url).toBe(`${SERVER}/api/shares?listed=true`);
    expect(h.questions).toEqual([]);
    expect(JSON.parse(h.out())).toMatchObject({
      command: "share",
      ok: true,
      dryRun: false,
      id: SHARE_ID,
      url: `${SERVER}/s/${SHARE_ID}/`,
      listed: true,
      deleteToken: TOKEN,
      savedTo: savedPath(),
    });
  });

  it("--public warns that a check without a score won't be listed", async () => {
    const h = harness({ answer: () => created(true) });
    await run(
      ["node", "shakedown", "share", "--server", SERVER, "--yes", "--public"],
      h.io,
      h.deps,
    );
    expect(h.out()).toContain("no Shakedown Score, so the public index won't list it");
    expect(h.out()).toContain(`shakedown analyze ${CHECK}`);
    expect(h.out()).toContain("listed once it has been reviewed");
    const quiet = harness();
    await run(["node", "shakedown", "share", "--server", SERVER, "--yes"], quiet.io, quiet.deps);
    expect(quiet.out()).not.toContain("Shakedown Score");
  });

  it("--json never asks: it needs --yes", async () => {
    const h = harness({ interactive: true, answers: ["y"] });
    expect(
      await run(["node", "shakedown", "share", "--server", SERVER, "--json"], h.io, h.deps),
    ).toBe(ExitCode.UsageOrConfigError);
    expect(h.questions).toEqual([]);
    expect(h.seen).toEqual([]);
  });

  it("a refusal is an environment error with the service's message, and nothing is saved", async () => {
    const h = harness({ answer: () => refused(429, "RATE_LIMITED", "too many uploads") });
    expect(
      await run(["node", "shakedown", "share", "--server", SERVER, "--yes"], h.io, h.deps),
    ).toBe(ExitCode.EnvironmentError);
    expect(h.err()).toContain("too many uploads (RATE_LIMITED)");
    expect(h.err()).toContain("Wait a minute");
    expect(existsSync(savedPath())).toBe(false);
  });

  it("refuses plain http to anywhere but this machine", async () => {
    const h = harness();
    expect(
      await run(
        ["node", "shakedown", "share", "--server", "http://share.example.com", "--yes"],
        h.io,
        h.deps,
      ),
    ).toBe(ExitCode.UsageOrConfigError);
    expect(h.err()).toContain("must use https");
    expect(h.seen).toEqual([]);
  });
});

describe("shakedown unshare", () => {
  const savedPath = () => join(project, ".shakedown", "shares", "uploads", `${SHARE_ID}.json`);
  function saveRecord(server = SERVER) {
    mkdirSync(join(project, ".shakedown", "shares", "uploads"), { recursive: true });
    writeFileSync(
      savedPath(),
      JSON.stringify({
        schemaVersion: 1,
        id: SHARE_ID,
        url: `${server}/s/${SHARE_ID}/`,
        server,
        deleteToken: TOKEN,
        listed: false,
        checkId: CHECK,
        uploadedAt: "2026-12-06T12:00:00.000Z",
      }),
    );
  }

  it("deletes with the saved token at the saved service, and forgets the record", async () => {
    saveRecord();
    const h = harness({ answer: () => new Response(null, { status: 204 }) });
    expect(await run(["node", "shakedown", "unshare", SHARE_ID], h.io, h.deps)).toBe(
      ExitCode.Success,
    );
    expect(h.seen).toHaveLength(1);
    expect(h.seen[0]?.method).toBe("DELETE");
    expect(h.seen[0]?.url).toBe(`${SERVER}/api/shares/${SHARE_ID}`);
    expect(h.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(h.out()).toContain(`Deleted share ${SHARE_ID}.`);
    expect(existsSync(savedPath())).toBe(false);
  });

  it("takes a link and --token when nothing is saved, asking the link's site", async () => {
    const h = harness({ answer: () => new Response(null, { status: 204 }) });
    const other = "https://share.example.com";
    expect(
      await run(
        ["node", "shakedown", "unshare", `${other}/s/${SHARE_ID}/checks/x`, "--token", TOKEN],
        h.io,
        h.deps,
      ),
    ).toBe(ExitCode.Success);
    expect(h.seen[0]?.url).toBe(`${other}/api/shares/${SHARE_ID}`);
  });

  it("a share that's already gone counts as deleted", async () => {
    saveRecord();
    const h = harness({ answer: () => refused(404, "NOT_FOUND", "no such share") });
    expect(await run(["node", "shakedown", "unshare", SHARE_ID, "--json"], h.io, h.deps)).toBe(
      ExitCode.Success,
    );
    expect(JSON.parse(h.out())).toMatchObject({ deleted: false, alreadyGone: true });
    expect(existsSync(savedPath())).toBe(false);
  });

  it("a wrong token fails and keeps the record", async () => {
    saveRecord();
    const h = harness({
      answer: () => refused(403, "WRONG_TOKEN", "that isn't this share's delete token"),
    });
    expect(await run(["node", "shakedown", "unshare", SHARE_ID], h.io, h.deps)).toBe(
      ExitCode.EnvironmentError,
    );
    expect(h.err()).toContain("(WRONG_TOKEN)");
    expect(existsSync(savedPath())).toBe(true);
  });

  it("without a saved or given token, says to pass --token and sends nothing", async () => {
    const h = harness();
    expect(
      await run(["node", "shakedown", "unshare", SHARE_ID, "--server", SERVER], h.io, h.deps),
    ).toBe(ExitCode.UsageOrConfigError);
    expect(h.err()).toContain("--token");
    expect(h.seen).toEqual([]);
  });

  it("says an unusable address came from the link, not --server", async () => {
    const h = harness();
    expect(
      await run(
        [
          "node",
          "shakedown",
          "unshare",
          `http://share.example.com/s/${SHARE_ID}/`,
          "--token",
          TOKEN,
        ],
        h.io,
        h.deps,
      ),
    ).toBe(ExitCode.UsageOrConfigError);
    expect(h.err()).toContain("the link must use https");
    expect(h.seen).toEqual([]);
  });

  it("refuses something that isn't a share id or link", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "unshare", "not-a-share"], h.io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(h.err()).toContain("not a share id or link");
  });
});

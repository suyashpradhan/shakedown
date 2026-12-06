import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShakedownError } from "@shakedown-dev/schemas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deleteShare,
  type Fetch,
  readUpload,
  resolveShareServer,
  type SavedUpload,
  saveUpload,
  shareIdFrom,
  uploadShare,
} from "./share-client.js";

const ID = "abcdefghijklmnopqrstuvwxyz";
const OTHER_ID = "zyxwvutsrqponmlkjihgfedcba";
const TOKEN = `sd_del_${"t".repeat(43)}`;
const SERVER = new URL("https://share.example.com");

function answering(response: () => Response): { fetch: Fetch; inits: RequestInit[] } {
  const inits: RequestInit[] = [];
  const fetch: Fetch = async (_input, init) => {
    inits.push(init ?? {});
    return response();
  };
  return { fetch, inits };
}

function created(overrides: Record<string, unknown> = {}): Response {
  return Response.json(
    {
      schemaVersion: 1,
      ok: true,
      id: ID,
      url: `${SERVER.origin}/s/${ID}/`,
      deleteToken: TOKEN,
      listed: false,
      bytes: 10,
      packedBytes: 5,
      ...overrides,
    },
    { status: 201 },
  );
}

async function failure(promise: Promise<unknown>): Promise<ShakedownError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ShakedownError))
    throw new Error(`expected a ShakedownError, got ${String(error)}`);
  return error;
}

describe("resolveShareServer", () => {
  it("takes --server over the environment, keeping only the origin", () => {
    const env = { SHAKEDOWN_SHARE_URL: "https://env.example.com" };
    expect(resolveShareServer("https://flag.example.com/some/path?x=1", env).href).toBe(
      "https://flag.example.com/",
    );
    expect(resolveShareServer(undefined, env).href).toBe("https://env.example.com/");
  });

  it("treats an empty variable as unset", () => {
    expect(() => resolveShareServer(undefined, { SHAKEDOWN_SHARE_URL: "" })).toThrow(
      "no share service is set",
    );
  });

  it("allows plain http only to this machine", () => {
    for (const ok of ["http://localhost:8787", "http://127.0.0.1:8799", "http://[::1]:8787"]) {
      expect(() => resolveShareServer(ok, {})).not.toThrow();
    }
    for (const bad of ["http://share.example.com", "http://127.0.0.2", "ftp://share.example.com"]) {
      expect(() => resolveShareServer(bad, {})).toThrow("must use https");
    }
  });

  it("refuses a URL with credentials, and one that isn't a URL", () => {
    expect(() => resolveShareServer("https://me:pw@share.example.com", {})).toThrow(
      "user name or password",
    );
    expect(() => resolveShareServer("share.example.com", {})).toThrow("isn't a URL");
  });
});

describe("shareIdFrom", () => {
  it("takes the id itself, or a link to any page of the share", () => {
    expect(shareIdFrom(ID)).toBe(ID);
    expect(shareIdFrom(` ${ID}\n`)).toBe(ID);
    expect(shareIdFrom(`https://share.example.com/s/${ID}/`)).toBe(ID);
    expect(shareIdFrom(`https://share.example.com/s/${ID}/checks/c1/runs/r1#S5`)).toBe(ID);
  });

  it("refuses anything else", () => {
    for (const bad of [
      "",
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
      `${ID}a`,
      `https://x.example/t/${ID}/`,
      "../../etc",
    ]) {
      expect(() => shareIdFrom(bad)).toThrow("not a share id or link");
    }
  });
});

describe("uploadShare", () => {
  const gzipped = new Uint8Array([31, 139, 8, 0]);

  it("posts the bytes, never following redirects", async () => {
    const service = answering(() => created());
    const uploaded = await uploadShare({
      server: SERVER,
      gzipped,
      listed: false,
      fetch: service.fetch,
    });
    expect(uploaded.id).toBe(ID);
    expect(service.inits[0]?.redirect).toBe("error");
    expect(service.inits[0]?.body).toEqual(gzipped);
  });

  it("takes only 201 as an upload: another success means something else answered", async () => {
    const service = answering(() =>
      Response.json(
        JSON.parse(
          JSON.stringify({
            schemaVersion: 1,
            ok: true,
            id: ID,
            url: `${SERVER.origin}/s/${ID}/`,
            deleteToken: TOKEN,
            listed: false,
            bytes: 1,
            packedBytes: 1,
          }),
        ),
        { status: 200 },
      ),
    );
    const error = await failure(
      uploadShare({ server: SERVER, gzipped, listed: false, fetch: service.fetch }),
    );
    expect(error.message).toBe("the share service refused the upload (HTTP 200)");
  });

  it("refuses a link on another site", async () => {
    const service = answering(() => created({ url: `https://elsewhere.example/s/${ID}/` }));
    const error = await failure(
      uploadShare({ server: SERVER, gzipped, listed: false, fetch: service.fetch }),
    );
    expect(error.code).toBe("SHARE_FAILED");
    expect(error.message).toContain("another site");
  });

  it("refuses an answer that isn't a share", async () => {
    for (const body of [
      { ok: true },
      { ...{ schemaVersion: 1, ok: true, id: ID }, deleteToken: "short" },
    ]) {
      const service = answering(() => Response.json(body, { status: 201 }));
      const error = await failure(
        uploadShare({ server: SERVER, gzipped, listed: false, fetch: service.fetch }),
      );
      expect(error.message).toContain("isn't a share");
    }
  });

  it("names the status when the refusal isn't the service's JSON", async () => {
    const service = answering(() => new Response("<h1>Bad gateway</h1>", { status: 502 }));
    const error = await failure(
      uploadShare({ server: SERVER, gzipped, listed: false, fetch: service.fetch }),
    );
    expect(error.message).toBe("the share service refused the upload (HTTP 502)");
  });

  it("keeps the service's message to one bounded line", async () => {
    const service = answering(() =>
      Response.json(
        {
          schemaVersion: 1,
          ok: false,
          error: { code: "INVALID_BUNDLE", message: `bad\n\n${"x".repeat(1000)}` },
        },
        { status: 400 },
      ),
    );
    const error = await failure(
      uploadShare({ server: SERVER, gzipped, listed: false, fetch: service.fetch }),
    );
    expect(error.message).not.toContain("\n");
    expect(error.message.length).toBeLessThan(400);
    expect(error.hint).toContain("Update Shakedown");
  });

  it("says when the service can't be reached", async () => {
    const fetch: Fetch = async () => {
      throw new TypeError("fetch failed");
    };
    const error = await failure(uploadShare({ server: SERVER, gzipped, listed: false, fetch }));
    expect(error.code).toBe("SHARE_FAILED");
    expect(error.message).toBe("can't reach the share service at https://share.example.com");
  });

  it("says when the service didn't answer in time", async () => {
    const fetch: Fetch = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    const error = await failure(uploadShare({ server: SERVER, gzipped, listed: false, fetch }));
    expect(error.message).toBe("https://share.example.com didn't answer in time");
  });
});

describe("deleteShare", () => {
  const options = (fetch: Fetch) => ({ server: SERVER, id: ID, token: TOKEN, fetch });

  it("is true on 204 and false when the share was already gone", async () => {
    expect(
      await deleteShare(options(answering(() => new Response(null, { status: 204 })).fetch)),
    ).toBe(true);
    expect(
      await deleteShare(options(answering(() => new Response(null, { status: 404 })).fetch)),
    ).toBe(false);
  });

  it("fails on a wrong token", async () => {
    const service = answering(() =>
      Response.json(
        { schemaVersion: 1, ok: false, error: { code: "WRONG_TOKEN", message: "no" } },
        { status: 403 },
      ),
    );
    const error = await failure(deleteShare(options(service.fetch)));
    expect(error.code).toBe("SHARE_FAILED");
    expect(error.hint).toContain("--token");
  });
});

describe("saved uploads", () => {
  let outDir: string;
  beforeEach(() => {
    outDir = mkdtempSync(join(tmpdir(), "shakedown-uploads-"));
  });
  afterEach(() => rmSync(outDir, { recursive: true, force: true }));

  const upload = (id: string, uploadedAt: string): SavedUpload => ({
    schemaVersion: 1,
    id,
    url: `https://share.example.com/s/${id}/`,
    server: "https://share.example.com",
    deleteToken: TOKEN,
    listed: false,
    checkId: "c1",
    uploadedAt,
  });

  it("reads back what was saved, and nothing from a damaged file", () => {
    saveUpload(outDir, upload(ID, "2026-12-06T10:00:00.000Z"));
    writeFileSync(join(outDir, "shares", "uploads", `${OTHER_ID}.json`), "{");
    expect(readUpload(outDir, ID)?.deleteToken).toBe(TOKEN);
    expect(readUpload(outDir, OTHER_ID)).toBeUndefined();
  });

  it("never reads a path that isn't a share id", () => {
    mkdirSync(join(outDir, "shares", "uploads"), { recursive: true });
    writeFileSync(
      join(outDir, "shares", "secret.json"),
      JSON.stringify(upload(ID, "2026-12-06T10:00:00.000Z")),
    );
    expect(readUpload(outDir, "../secret")).toBeUndefined();
  });
});

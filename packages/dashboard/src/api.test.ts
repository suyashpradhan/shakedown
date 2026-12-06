import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchReport, fetchReports, fetchRun, fetchShare } from "./api.js";
import { shareBundle } from "./testing/fixtures.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(status: number, body: unknown) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("the data layer", () => {
  it("fetches the list, a bundle and a run, with ids escaped", async () => {
    const fetch = answer(200, { schemaVersion: 1, reports: [{ checkId: "a" }] });
    expect(await fetchReports()).toEqual([{ checkId: "a" }]);
    await fetchReport("a/../b");
    await fetchRun("r/../s");
    expect(fetch.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      "/api/reports",
      "/api/reports/a%2F..%2Fb",
      "/api/runs/r%2F..%2Fs",
    ]);
  });

  it("turns the API's JSON error into an ApiError with its hint", async () => {
    answer(404, {
      ok: false,
      error: { code: "INVALID_ARGUMENT", message: "no check named x", hint: "Run a check first." },
    });
    const error = await fetchReport("x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 404,
      message: "no check named x",
      hint: "Run a check first.",
    });
  });

  it("says what it got when the answer isn't the API's error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>", { status: 502 })),
    );
    await expect(fetchReports()).rejects.toMatchObject({
      status: 502,
      message: "the server answered 502",
    });
  });

  it("says the server may have stopped when it can't be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(fetchReports()).rejects.toMatchObject({
      message: "can't reach shakedown view",
      hint: "Is it still running? Start it again with: shakedown view",
    });
  });
});

describe("fetchShare", () => {
  it("fetches a share bundle from the address the page names", async () => {
    const fetch = answer(200, shareBundle());
    expect(await fetchShare("/s/abc123/bundle.json")).toMatchObject({ kind: "shakedown-share" });
    expect(fetch.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["/s/abc123/bundle.json"]);
  });

  it("refuses a file that isn't a share bundle it can show", async () => {
    answer(200, { schemaVersion: 1, reports: [] });
    await expect(fetchShare("/bundle.json")).rejects.toThrow(
      "this isn't a Shakedown shared report this page can show",
    );
    answer(200, { ...shareBundle(), schemaVersion: 2 });
    await expect(fetchShare("/bundle.json")).rejects.toBeInstanceOf(ApiError);
  });

  it("doesn't mention shakedown view when the share can't be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(fetchShare("/bundle.json")).rejects.toMatchObject({
      message: "can't load this shared report",
      hint: "Check your connection, then reload the page.",
    });
  });
});

import { describe, expect, it } from "vitest";
import { type FetchLimits, fetchText } from "./fetch.js";

const ORIGIN = "https://docs.example.test";

function limits(fetch: typeof globalThis.fetch, signal?: AbortSignal): FetchLimits {
  return {
    fetch,
    timeoutMs: 5_000,
    maxBytes: 1_000_000,
    userAgent: "test",
    ...(signal === undefined ? {} : { signal }),
  };
}

const failing: typeof fetch = async () => {
  throw new TypeError("fetch failed");
};

describe("fetchText with an AbortSignal", () => {
  it("makes no request once aborted", async () => {
    let requests = 0;
    const counting: typeof fetch = async () => {
      requests++;
      return new Response("hi");
    };
    await expect(
      fetchText(`${ORIGIN}/a`, ORIGIN, "text/html", limits(counting, AbortSignal.abort())),
    ).rejects.toMatchObject({ code: "ABORTED" });
    expect(requests).toBe(0);
  });

  it("throws ABORTED for a request the signal cut, not a failed page", async () => {
    const controller = new AbortController();
    const cut: typeof fetch = async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    };
    await expect(
      fetchText(`${ORIGIN}/a`, ORIGIN, "text/html", limits(cut, controller.signal)),
    ).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("still reports an ordinary failure as a failed page", async () => {
    const fetched = await fetchText(
      `${ORIGIN}/a`,
      ORIGIN,
      "text/html",
      limits(failing, new AbortController().signal),
    );
    expect(fetched).toMatchObject({ ok: false });
  });

  it("passes a signal to each request that the caller's signal fires", async () => {
    const controller = new AbortController();
    let given: AbortSignal | undefined;
    const capture: typeof fetch = async (_url, init) => {
      given = init?.signal ?? undefined;
      return new Response("hi", { headers: { "content-type": "text/plain" } });
    };
    await fetchText(`${ORIGIN}/a`, ORIGIN, "text/plain", limits(capture, controller.signal));
    expect(given?.aborted).toBe(false);
    controller.abort();
    expect(given?.aborted).toBe(true);
  });
});

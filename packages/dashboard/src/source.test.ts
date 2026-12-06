import { ShareBundleSchema } from "@shakedown-dev/schemas";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.js";
import { localSource, readSource, SHARE_META, shareBasepath, shareSource } from "./source.js";
import { CHECK_ID, MISSING_RUN, shareBundle } from "./testing/fixtures.js";

/** A document whose head has these meta tags, as `querySelector` sees them. */
function page(meta: Record<string, string>): Document {
  return {
    querySelector: (selector: string) => {
      const name = /meta\[name="([^"]+)"\]/.exec(selector)?.[1];
      const content = name === undefined ? undefined : meta[name];
      return content === undefined ? null : { content };
    },
  } as unknown as Document;
}

describe("the share fixture", () => {
  it("is a valid share bundle", () => {
    expect(() => ShareBundleSchema.parse(shareBundle())).not.toThrow();
  });
});

describe("readSource", () => {
  it("uses shakedown view's API when the page names no bundle", () => {
    expect(readSource(page({}))).toBe(localSource);
  });

  it("reads the bundle the page names, with the pages under its folder", () => {
    const source = readSource(page({ [SHARE_META]: "/s/abc123/bundle.json" }));
    expect(source).toMatchObject({ kind: "share", basepath: "/s/abc123" });
  });
});

describe("shareBasepath", () => {
  it("is the bundle's folder, or / at the root", () => {
    expect(shareBasepath("/s/abc123/bundle.json")).toBe("/s/abc123");
    expect(shareBasepath("/bundle.json")).toBe("/");
    expect(shareBasepath("https://share.example/s/x/bundle.json")).toBe("/s/x");
  });
});

describe("shareSource", () => {
  it("answers every question from one fetch of the bundle", async () => {
    const share = shareBundle();
    const load = vi.fn(async () => share);
    const source = shareSource("/s/abc123/bundle.json", load);
    expect(await source.reports()).toEqual([
      {
        checkId: CHECK_ID,
        startUrl: share.report.check.startUrl,
        startedAt: share.report.check.startedAt,
      },
    ]);
    expect(await source.report(CHECK_ID)).toBe(share.report);
    expect(await source.run("run-6")).toBe(share.runs[0]);
    expect(await source.share()).toBe(share);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("/s/abc123/bundle.json");
  });

  it("fetches again after a failure, instead of keeping it", async () => {
    const load = vi
      .fn<(url: string) => Promise<ReturnType<typeof shareBundle>>>()
      .mockRejectedValueOnce(new ApiError("offline", 0))
      .mockResolvedValue(shareBundle());
    const source = shareSource("/bundle.json", load);
    await expect(source.share()).rejects.toThrow("offline");
    await expect(source.share()).resolves.toMatchObject({ kind: "shakedown-share" });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("says which check it holds when asked for another", async () => {
    const source = shareSource("/bundle.json", async () => shareBundle());
    await expect(source.report("other-check")).rejects.toMatchObject({
      status: 404,
      message: `this shared report holds check ${CHECK_ID}, not other-check`,
    });
  });

  it("says when a run was left out because its files were missing, and when there's no such run", async () => {
    const source = shareSource("/bundle.json", async () => shareBundle());
    await expect(source.run(MISSING_RUN)).rejects.toMatchObject({
      status: 404,
      message: "this run wasn't included in the shared report",
      hint: "Its files were missing on the machine it was shared from.",
    });
    await expect(source.run("run-99")).rejects.toMatchObject({
      status: 404,
      message: "this shared report has no run run-99",
    });
  });
});

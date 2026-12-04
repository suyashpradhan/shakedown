import { describe, expect, it } from "vitest";
import { readDocs } from "./reader.js";

// The reader against real docs sites, one per way of finding pages. Off by
// default: it depends on other people's sites, which change. Free; no key.
//
//   SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/docs/reader.live.test.ts

const LIVE = process.env.SHAKEDOWN_LIVE_TESTS === "1";

describe.skipIf(!LIVE)("readDocs against real docs sites (live)", () => {
  it.each([
    ["https://resend.com/docs", "llms.txt", "markdown"],
    ["https://docusaurus.io/docs", "sitemap", "html"],
    ["https://open-meteo.com/en/docs", "links", "html"],
  ] as const)(
    "%s is found by %s",
    async (url, discovery, format) => {
      const map = await readDocs(url, { maxPages: 3 });
      expect(map.discovery).toBe(discovery);
      expect(map.pages).toHaveLength(3);
      expect(map.truncated).toBe(true);
      for (const page of map.pages) {
        expect(page.format).toBe(format);
        expect(page.title).not.toBe("");
        expect(page.markdown.length).toBeGreaterThan(200);
        expect(page.url.startsWith(url)).toBe(true);
      }
    },
    60_000,
  );
});

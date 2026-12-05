import type { HttpExchange } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { docsPagesRead } from "./docs-reads.js";

function get(
  url: string,
  status: number | null = 200,
  extra: Partial<HttpExchange> = {},
  contentType = "text/html; charset=utf-8",
) {
  const { hostname } = new URL(url);
  return {
    id: url,
    startedAt: "2026-12-04T10:00:00.000Z",
    durationMs: 5,
    category: "target",
    request: { method: "GET", url, host: hostname, headers: {} },
    ...(status === null ? {} : { response: { status, headers: { "Content-Type": contentType } } }),
    ...extra,
  } as HttpExchange;
}

const DOCS = "https://open-meteo.test/en/docs";

describe("docsPagesRead", () => {
  it("counts distinct pages at or under the docs root that loaded", () => {
    expect(
      docsPagesRead(
        [
          get("https://open-meteo.test/en/docs"),
          get("https://open-meteo.test/en/docs/"),
          get("https://open-meteo.test/en/docs/air-quality-api"),
          get("https://open-meteo.test/en/docs/air-quality-api?lang=en#hourly"),
          get("http://open-meteo.test/en/docs/historical-weather-api"),
        ],
        DOCS,
      ),
    ).toBe(3);
  });

  it("leaves out other hosts, pages outside the root, the API, and look-alike paths", () => {
    expect(
      docsPagesRead(
        [
          get("https://api.open-meteo.test/v1/forecast?latitude=52.52"),
          get("https://open-meteo.test/en/features"),
          get("https://open-meteo.test/en/docsearch"),
          get("https://docs.other.test/en/docs"),
        ],
        DOCS,
      ),
    ).toBe(0);
  });

  it("counts only 2xx responses: not redirects, errors, blocked or failed requests", () => {
    expect(
      docsPagesRead(
        [
          get("https://open-meteo.test/en/docs/a", 301),
          get("https://open-meteo.test/en/docs/b", 404),
          get("https://open-meteo.test/en/docs/c", null, {
            blocked: { rule: "allowlist", reason: "not allowed" },
          }),
          get("https://open-meteo.test/en/docs/d", null, { error: "connection reset" }),
          get("https://open-meteo.test/en/docs/e", 200, {
            blocked: { rule: "secret", reason: "withheld" },
          }),
        ],
        DOCS,
      ),
    ).toBe(0);
  });

  it("counts llms.txt anywhere on the docs host", () => {
    expect(
      docsPagesRead(
        [get("https://open-meteo.test/llms.txt"), get("https://open-meteo.test/llms-full.txt")],
        DOCS,
      ),
    ).toBe(2);
  });

  it("counts every page on the host when the docs are at its root", () => {
    expect(
      docsPagesRead(
        [get("https://docs.stripe.test/payments"), get("https://docs.stripe.test/")],
        "https://docs.stripe.test",
      ),
    ).toBe(2);
  });

  it("leaves out the API's JSON when the docs are at the root of the API's host", () => {
    const root = "https://api.eyewall.test/";
    expect(
      docsPagesRead(
        [
          get("https://api.eyewall.test/v1/nfl/games", 200, {}, "application/json"),
          get("https://api.eyewall.test/v1/nfl/teams", 200, {}, "application/json; charset=utf-8"),
          get("https://api.eyewall.test/docs"),
          get("https://api.eyewall.test/llms.txt", 200, {}, "text/plain"),
        ],
        root,
      ),
    ).toBe(2);
  });

  it("counts an OpenAPI document anywhere on the docs host, whatever its type", () => {
    expect(
      docsPagesRead(
        [
          get("https://open-meteo.test/openapi.json", 200, {}, "application/json"),
          get("https://open-meteo.test/api/v2/swagger.yaml", 200, {}, "application/yaml"),
          get("https://open-meteo.test/data.json", 200, {}, "application/json"),
        ],
        DOCS,
      ),
    ).toBe(2);
  });

  it("counts only GETs", () => {
    expect(
      docsPagesRead(
        [
          get("https://open-meteo.test/en/docs/search", 200, {
            request: {
              method: "POST",
              url: "https://open-meteo.test/en/docs/search",
              host: "open-meteo.test",
              headers: {},
            },
          }),
        ],
        DOCS,
      ),
    ).toBe(0);
  });

  it("reads the content type whatever its case, and counts a page with none", () => {
    expect(
      docsPagesRead(
        [
          get("https://open-meteo.test/en/docs/a", 200, {
            response: { status: 200, headers: { "content-type": "TEXT/MARKDOWN" } },
          }),
          get("https://open-meteo.test/en/docs/b", 200, { response: { status: 200, headers: {} } }),
          get("https://open-meteo.test/en/docs/c.png", 200, {}, "image/png"),
        ],
        DOCS,
      ),
    ).toBe(2);
  });
});

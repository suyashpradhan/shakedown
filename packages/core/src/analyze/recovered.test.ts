import type { HttpExchange } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import { request } from "./fixtures.test-helpers.js";
import { endpointOf, errorBody, isSpecProbe, recoveredErrors } from "./recovered.js";

const DOCS = "https://acme.test/docs";

/** A JSON API exchange: `method url → status`, with a JSON body. */
function api(
  id: string,
  t: number,
  method: string,
  url: string,
  status: number,
  body?: unknown,
): HttpExchange {
  const h = request(id, t, url, status);
  return {
    ...h,
    request: { ...h.request, method },
    response: {
      status,
      headers: { "content-type": "application/json" },
      ...(body === undefined
        ? {}
        : { body: { text: JSON.stringify(body), totalBytes: 1, truncated: false } }),
    },
  };
}

/** A docs page read: GET `url` → 200 HTML with `text`. */
function page(id: string, t: number, url: string, text: string): HttpExchange {
  const h = request(id, t, url, 200);
  return {
    ...h,
    response: {
      status: 200,
      headers: { "content-type": "text/html" },
      body: { text, totalBytes: text.length, truncated: false },
    },
  };
}

describe("isSpecProbe", () => {
  it.each([
    "https://acme.test/openapi.json",
    "https://acme.test/api/v1/openapi.yaml",
    "https://acme.test/swagger.json",
    "https://acme.test/api-docs",
    "https://acme.test/health",
    "https://acme.test/api/v1/healthz",
    "https://acme.test/api",
    "https://acme.test/api/v1",
    "https://acme.test/v2/",
    "https://acme.test/",
    "https://acme.test/.well-known/openid-configuration",
  ])("counts a refused GET %s", (url) => {
    expect(isSpecProbe(request("p", 1, url, 404))).toBe(true);
  });

  it("leaves out wrong calls to real endpoints, answered requests, other methods and blocked requests", () => {
    expect(isSpecProbe(request("a", 1, "https://acme.test/api/v1/orders/ord_1", 404))).toBe(false);
    expect(isSpecProbe(request("b", 1, "https://acme.test/openapi.json", 200))).toBe(false);
    expect(isSpecProbe(api("c", 1, "POST", "https://acme.test/api/v1", 405))).toBe(false);
    expect(isSpecProbe(request("d", 1, "https://acme.test/openapi.json", 500))).toBe(false);
    expect(isSpecProbe(request("e", 1, "https://acme.test/openapi.json", null))).toBe(false);
    expect(
      isSpecProbe({
        ...request("f", 1, "https://acme.test/openapi.json", 403),
        blocked: { rule: "host", reason: "host not allowed" },
      }),
    ).toBe(false);
  });
});

describe("endpointOf", () => {
  it("puts {id} for ids and keeps version segments", () => {
    expect(endpointOf("https://acme.test/api/v1/orders/ord_5002?x=1")).toBe("/api/v1/orders/{id}");
    expect(endpointOf("https://acme.test/api/v1/payments/pay_9001/refunds")).toBe(
      "/api/v1/payments/{id}/refunds",
    );
    expect(endpointOf("https://acme.test/v2/users/42/")).toBe("/v2/users/{id}");
    expect(endpointOf("https://acme.test/api/v1/customers")).toBe("/api/v1/customers");
    expect(endpointOf("not a url")).toBeUndefined();
  });
});

describe("errorBody", () => {
  it("reads the common error shapes and shortens long text", () => {
    expect(
      errorBody('{"error":{"code":"precondition_required","message":"Send If-Match"}}'),
    ).toEqual({ code: "precondition_required", message: "Send If-Match" });
    expect(errorBody('{"error":"bad amount"}')).toEqual({ message: "bad amount" });
    expect(errorBody('{"detail":"nope"}')).toEqual({ message: "nope" });
    expect(errorBody("plain text")).toEqual({ message: "plain text" });
    expect(errorBody(undefined)).toEqual({ message: "(no body)" });
    expect(errorBody("x".repeat(500)).message).toHaveLength(200);
  });
});

describe("recoveredErrors", () => {
  const orders = page("d1", 1, `${DOCS}/orders`, "PUT /api/v1/orders/{id} … /api/v1/orders");
  const payments = page("d2", 1.5, `${DOCS}/payments`, "see /api/v1/orders for orders");

  it("finds an error the run got past on the same endpoint, with the API's words and the page", () => {
    const found = recoveredErrors(
      [
        orders,
        payments,
        api("a", 2, "PUT", "https://acme.test/api/v1/orders/ord_5002", 428, {
          error: { code: "precondition_required", message: "Send the order's ETag in If-Match." },
        }),
        api("b", 3, "GET", "https://acme.test/api/v1/orders/ord_5002", 200),
        api("c", 4, "PUT", "https://acme.test/api/v1/orders/ord_5002", 200),
      ],
      DOCS,
    );
    expect(found).toEqual([
      {
        method: "PUT",
        endpoint: "/api/v1/orders/{id}",
        status: 428,
        code: "precondition_required",
        message: "Send the order's ETag in If-Match.",
        exchangeId: "a",
        page: "/docs/orders",
      },
    ]);
  });

  it("keeps the first of several errors on one endpoint", () => {
    const found = recoveredErrors(
      [
        api("a", 2, "POST", "https://acme.test/api/v1/payments", 400, { error: "missing key" }),
        api("b", 3, "POST", "https://acme.test/api/v1/payments", 422, { error: "amount" }),
        api("c", 4, "POST", "https://acme.test/api/v1/payments", 201),
      ],
      DOCS,
    );
    expect(found.map((r) => [r.status, r.exchangeId])).toEqual([[400, "a"]]);
    expect(found[0]?.page).toBeUndefined();
  });

  it("leaves out errors never recovered from, other methods, ids not found, conflicts and probes", () => {
    const found = recoveredErrors(
      [
        api("a", 2, "POST", "https://acme.test/api/v1/refunds", 422),
        api("b", 2.1, "DELETE", "https://acme.test/api/v1/orders/ord_1", 400),
        api("c", 2.2, "GET", "https://acme.test/api/v1/orders/ord_1", 200),
        api("d", 2.3, "GET", "https://acme.test/api/v1/customers/cus_9", 404),
        api("e", 2.4, "GET", "https://acme.test/api/v1/customers/cus_1", 200),
        api("f", 2.5, "POST", "https://acme.test/api/v1/customers", 409),
        api("g", 2.6, "POST", "https://acme.test/api/v1/customers", 201),
        api("h", 2.7, "GET", "https://acme.test/api/v1", 400),
        api("i", 2.8, "GET", "https://acme.test/api/v1/", 200),
      ],
      DOCS,
    );
    expect(found).toEqual([]);
  });

  it("takes a page read after the error when none was read before it", () => {
    const found = recoveredErrors(
      [
        api("a", 2, "PUT", "https://acme.test/api/v1/orders/ord_1", 428),
        page("d", 3, `${DOCS}/orders`, "PUT /api/v1/orders/{id} needs If-Match"),
        api("b", 4, "PUT", "https://acme.test/api/v1/orders/ord_1", 200),
      ],
      DOCS,
    );
    expect(found[0]?.page).toBe("/docs/orders");
  });

  it("orders by time, not by the order exchanges were recorded in", () => {
    const found = recoveredErrors(
      [
        api("ok", 5, "PUT", "https://acme.test/api/v1/orders/ord_1", 200),
        api("err", 2, "PUT", "https://acme.test/api/v1/orders/ord_1", 412),
      ],
      DOCS,
    );
    expect(found.map((r) => r.exchangeId)).toEqual(["err"]);
  });
});

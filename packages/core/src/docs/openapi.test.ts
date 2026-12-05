import { describe, expect, it } from "vitest";
import { isOpenApiDocument, openApiToMarkdown, parseOpenApi, shape } from "./openapi.js";

const SPEC_URL = "https://api.storm.test/openapi.json";

const v31 = {
  openapi: "3.1.0",
  info: { title: "Storm API", version: "2.4", description: "Hurricane tracks." },
  servers: [{ url: "/v1", description: "production" }],
  components: {
    securitySchemes: {
      bearer: { type: "http", scheme: "bearer", description: "Send your key." },
      header: { type: "apiKey", in: "header", name: "X-Api-Key" },
    },
    parameters: {
      League: {
        name: "league",
        in: "path",
        required: true,
        schema: { type: "string", enum: ["nfl", "nba"] },
      },
    },
    schemas: {
      Storm: {
        type: "object",
        required: ["id", "name"],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          wind: { type: ["number", "null"] },
          category: { type: "integer", enum: [1, 2, 3, 4, 5] },
          parent: { $ref: "#/components/schemas/Storm" },
          track: { type: "array", items: { $ref: "#/components/schemas/Point" } },
        },
      },
      Point: {
        allOf: [
          { $ref: "#/components/schemas/LatLon" },
          { type: "object", properties: { at: { type: "string", format: "date-time" } } },
        ],
      },
      LatLon: {
        type: "object",
        required: ["lat"],
        properties: { lat: { type: "number" }, lon: { type: "number" } },
      },
    },
  },
  paths: {
    "/{league}/storms": {
      parameters: [{ $ref: "#/components/parameters/League" }],
      get: {
        summary: "List storms",
        parameters: [
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 100, default: 20 },
            description: "Storms per page.",
          },
          {
            name: "date",
            in: "query",
            schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", example: "2026-12-04" },
          },
        ],
        responses: {
          "200": {
            description: "The storms",
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/Storm" } },
              },
            },
          },
          "429": { description: "Too many requests" },
        },
      },
      post: {
        summary: "Report a storm",
        deprecated: true,
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/Point" } } },
        },
        responses: { "201": { description: "Created" } },
      },
    },
  },
};

describe("parseOpenApi", () => {
  it("reads JSON and YAML specs", () => {
    expect(parseOpenApi(JSON.stringify(v31))?.openapi).toBe("3.1.0");
    expect(parseOpenApi("openapi: 3.0.3\ninfo: {title: Y}\npaths: {}\n")?.openapi).toBe("3.0.3");
  });

  it("refuses anything that isn't an OpenAPI or Swagger document", () => {
    for (const text of [
      '{"not":"a spec"}',
      '{"openapi":"3.1.0"}',
      "[1,2]",
      "plain text",
      "",
      "a: [unclosed",
    ]) {
      expect(parseOpenApi(text), text).toBeUndefined();
    }
    expect(isOpenApiDocument({ swagger: "2.0", paths: [] })).toBe(false);
  });

  it("refuses a YAML alias bomb instead of expanding it", () => {
    const bomb = ["openapi: 3.0.0", "paths: {}", "a: &a [x,x,x,x,x,x,x,x,x,x]"]
      .concat(
        Array.from(
          { length: 8 },
          (_, i) =>
            `${"bcdefghi"[i]}: &${"bcdefghi"[i]} [${Array(10)
              .fill(`*${i === 0 ? "a" : "bcdefghi"[i - 1]}`)
              .join(",")}]`,
        ),
      )
      .join("\n");
    expect(parseOpenApi(bomb)).toBeUndefined();
  });
});

describe("openApiToMarkdown", () => {
  const { title, markdown } = openApiToMarkdown(v31, SPEC_URL);

  it("starts with the title, version, description, servers and authentication", () => {
    expect(title).toBe("Storm API");
    expect(markdown).toContain(
      "# Storm API\n\nOpenAPI 3.1.0 document, API version 2.4.\n\nHurricane tracks.",
    );
    // A relative server URL is resolved against where the spec was read.
    expect(markdown).toContain("Servers:\n- https://api.storm.test/v1 (production)");
    expect(markdown).toContain("- bearer: HTTP bearer authentication. Send your key.");
    expect(markdown).toContain("- header: API key in the header `X-Api-Key`");
  });

  it("writes one ## section per operation, with merged parameters and shapes", () => {
    expect(markdown).toContain("## GET /{league}/storms\n\nList storms");
    expect(markdown).toContain('- `league` (path, required): "nfl" | "nba"');
    expect(markdown).toContain("- `limit` (query): integer (default 20, 1–100). Storms per page.");
    expect(markdown).toContain(
      '- `date` (query): string (matches `^\\d{4}-\\d{2}-\\d{2}$`, e.g. "2026-12-04")',
    );
    expect(markdown).toContain("- 429: Too many requests");
    expect(markdown).toContain("## POST /{league}/storms\n\nReport a storm\n\nDeprecated.");
    expect(markdown).toContain(
      "Request body (required): `application/json`: { lat: number, lon?: number, at?: string (date-time) }",
    );
  });

  it("writes response schemas with refs, enums, nullable types and a cycle, by name when deep", () => {
    const line = markdown.split("\n").find((l) => l.startsWith("- 200:")) ?? "";
    expect(line).toContain("id: string (uuid)");
    expect(line).toContain("wind?: number | null");
    expect(line).toContain("category?: 1 | 2 | 3 | 4 | 5");
    expect(line).toContain("parent?: Storm"); // the cycle stops at its name
    expect(line).toContain("track?: Point[]"); // deeper than 3 levels: the name only
    // An array of objects isn't wrapped in parentheses because a field is nullable.
    expect(line).toContain("`application/json`: { id: string (uuid)");
    expect(line).toMatch(/\}\[\]$/);
  });

  it("reads Swagger 2.0: host, schemes, security definitions, body parameters", () => {
    const { markdown: md } = openApiToMarkdown(
      {
        swagger: "2.0",
        info: { title: "Old", version: "1" },
        host: "old.test",
        basePath: "/api",
        schemes: ["https"],
        securityDefinitions: { key: { type: "apiKey", in: "query", name: "api_key" } },
        paths: {
          "/pets": {
            post: {
              parameters: [
                {
                  name: "pet",
                  in: "body",
                  required: true,
                  schema: { type: "object", properties: { name: { type: "string" } } },
                },
                { name: "dry", in: "query", type: "boolean" },
              ],
              responses: { "200": { description: "OK", schema: { type: "string" } } },
            },
          },
        },
      },
      "https://old.test/swagger.json",
    );
    expect(md).toContain("Swagger 2.0 document, API version 1.");
    expect(md).toContain("Servers:\n- https://old.test/api");
    expect(md).toContain("- key: API key in the query `api_key`");
    expect(md).toContain("- `dry` (query): boolean");
    expect(md).not.toContain("`pet` (body");
    expect(md).toContain("Request body (required): { name?: string }");
    expect(md).toContain("- 200: OK. string");
  });
});

describe("shape", () => {
  it("stops nesting at depth 3 and caps long enums, objects and output", () => {
    const deep = {
      type: "object",
      properties: {
        a: {
          type: "object",
          properties: {
            b: {
              type: "object",
              properties: { c: { type: "object", properties: { d: { type: "string" } } } },
            },
          },
        },
      },
    };
    expect(shape({}, deep, 1, [])).toBe("{ a?: { b?: { c?: { … } } } }");
    const many = { enum: Array.from({ length: 12 }, (_, i) => i) };
    expect(shape({}, many, 1, [])).toBe("0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | … (2 more)");
    const wide = {
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [`p${i}`, { type: "string" }]),
      ),
    };
    expect(shape({}, wide, 1, [])).toContain("… 5 more");
    const huge = {
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: 25 }, (_, i) => [
          `property_with_a_long_name_${i}`,
          { type: "string", enum: ["aaaaaaaaaa", "bbbbbbbbbb", "cccccccccc"] },
        ]),
      ),
    };
    expect(shape({}, huge, 1, []).length).toBe(1501);
  });

  it("names a missing or remote ref, and an unknown schema, instead of throwing", () => {
    expect(shape({}, undefined, 1, [])).toBe("unknown");
    expect(shape({}, { $ref: "#/components/schemas/Missing" }, 1, [])).toBe("Missing");
    expect(shape({}, { $ref: "https://elsewhere.test/s.json" }, 1, [])).toBe("s.json");
    expect(
      shape(
        {},
        { type: "array", items: { oneOf: [{ type: "string" }, { type: "integer" }] } },
        1,
        [],
      ),
    ).toBe("(string | integer)[]");
  });
});

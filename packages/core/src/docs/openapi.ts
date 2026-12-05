import { parse as parseYaml } from "yaml";

// OpenAPI and Swagger documents as docs pages (ADR 0036). Many API docs put
// their reference in a spec file and render it in the browser with
// JavaScript (Scalar, Redoc, Swagger UI), which the reader can't run. The spec
// itself is plain data, so it's written out here as markdown: one `##` section
// per operation, with its parameters, request body and responses, and the
// servers and authentication at the top. The planner's page index lists the
// `##` headings, so each operation shows up there.

type Json = Record<string, unknown>;

/** Nested schemas are written out this deep; deeper ones by name only. */
const MAX_DEPTH = 3;
/** Properties shown per object; the rest are counted. */
const MAX_PROPERTIES = 25;
const MAX_ENUM = 10;
/** Characters per written-out schema. */
const MAX_SHAPE_CHARS = 1500;
const METHODS = ["get", "put", "post", "delete", "patch", "options", "head", "trace"] as const;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** True for a parsed OpenAPI 3.x or Swagger 2.0 document. */
export function isOpenApiDocument(value: unknown): value is Json {
  return (
    isObject(value) &&
    (typeof value.openapi === "string" || typeof value.swagger === "string") &&
    isObject(value.paths)
  );
}

/** The document in `text` (JSON, else YAML), or undefined if it isn't an OpenAPI document. */
export function parseOpenApi(text: string): Json | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    try {
      value = parseYaml(text, { maxAliasCount: 100 });
    } catch {
      return undefined;
    }
  }
  return isOpenApiDocument(value) ? value : undefined;
}

/**
 * The document as markdown. `url` is where it was read from: relative server
 * URLs are resolved against it, so the API's host appears in the text.
 */
export function openApiToMarkdown(doc: Json, url: string): { title: string; markdown: string } {
  const info = isObject(doc.info) ? doc.info : {};
  const title = str(info.title) ?? "API reference";
  const version = str(info.version);
  const spec = str(doc.openapi) ? `OpenAPI ${str(doc.openapi)}` : `Swagger ${str(doc.swagger)}`;
  const lines = [`# ${title}`, "", `${spec} document${version ? `, API version ${version}` : ""}.`];
  const description = str(info.description);
  if (description) lines.push("", description);

  const servers = serverUrls(doc, url);
  if (servers.length > 0) lines.push("", "Servers:", ...servers.map((s) => `- ${s}`));
  const auth = authentication(doc);
  if (auth.length > 0) lines.push("", "Authentication:", ...auth.map((a) => `- ${a}`));

  const paths = isObject(doc.paths) ? doc.paths : {};
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = resolve(doc, rawItem);
    if (!isObject(item)) continue;
    const shared = list(item.parameters);
    for (const method of METHODS) {
      const operation = item[method];
      if (isObject(operation))
        lines.push("", ...operationLines(doc, method, path, operation, shared));
    }
  }
  return { title, markdown: `${lines.join("\n").trim()}\n` };
}

function serverUrls(doc: Json, url: string): string[] {
  const absolute = (href: string) => {
    try {
      return new URL(href, url).href;
    } catch {
      return href;
    }
  };
  const servers = list(doc.servers)
    .filter(isObject)
    .flatMap((s) => {
      const href = str(s.url);
      if (href === undefined) return [];
      const note = str(s.description);
      return [`${absolute(href)}${note ? ` (${note})` : ""}`];
    });
  if (servers.length > 0) return servers;
  // Swagger 2.0: host, basePath and schemes.
  const host = str(doc.host);
  if (host === undefined) return str(doc.openapi) ? [] : [absolute(str(doc.basePath) ?? "/")];
  const schemes = list(doc.schemes).filter((s): s is string => typeof s === "string");
  return (schemes.length > 0 ? schemes : ["https"]).map(
    (scheme) => `${scheme}://${host}${str(doc.basePath) ?? ""}`,
  );
}

function authentication(doc: Json): string[] {
  const components = isObject(doc.components) ? doc.components : {};
  const schemes = isObject(components.securitySchemes)
    ? components.securitySchemes
    : isObject(doc.securityDefinitions)
      ? doc.securityDefinitions
      : {};
  return Object.entries(schemes).flatMap(([name, raw]) => {
    const scheme = resolve(doc, raw);
    if (!isObject(scheme)) return [];
    const type = str(scheme.type);
    let how: string;
    if (type === "http") how = `HTTP ${str(scheme.scheme) ?? ""} authentication`.replace("  ", " ");
    else if (type === "apiKey") how = `API key in the ${str(scheme.in)} \`${str(scheme.name)}\``;
    else if (type === "basic") how = "HTTP basic authentication";
    else how = type ?? "unknown";
    const note = str(scheme.description);
    return [`${name}: ${how}${note ? `. ${note}` : ""}`];
  });
}

function operationLines(
  doc: Json,
  method: string,
  path: string,
  operation: Json,
  shared: unknown[],
): string[] {
  const lines = [`## ${method.toUpperCase()} ${path}`];
  const summary = str(operation.summary);
  const description = str(operation.description);
  if (summary) lines.push("", summary);
  if (description && description !== summary) lines.push("", description);
  if (operation.deprecated === true) lines.push("", "Deprecated.");

  // Operation parameters override path-level ones with the same name and place.
  const byKey = new Map<string, Json>();
  for (const raw of [...shared, ...list(operation.parameters)]) {
    const param = resolve(doc, raw);
    if (isObject(param) && str(param.name)) byKey.set(`${param.in}:${param.name}`, param);
  }
  const params = [...byKey.values()].filter((p) => p.in !== "body");
  if (params.length > 0) {
    lines.push("", "Parameters:");
    for (const p of params) {
      const schema = isObject(p.schema) ? p.schema : p; // Swagger 2.0 puts the type on the parameter
      const note = str(p.description);
      const limits = constraints(resolve(doc, schema));
      lines.push(
        `- \`${str(p.name)}\` (${str(p.in)}${p.required === true ? ", required" : ""}): ` +
          `${shape(doc, schema, 1, [])}${limits ? ` (${limits})` : ""}${note ? `. ${note}` : ""}`,
      );
    }
  }

  const body = requestBody(doc, operation, [...byKey.values()]);
  if (body) lines.push("", body);

  const responses = isObject(operation.responses) ? operation.responses : {};
  const entries = Object.entries(responses);
  if (entries.length > 0) {
    lines.push("", "Responses:");
    for (const [status, raw] of entries) {
      const response = resolve(doc, raw);
      if (!isObject(response)) continue;
      const note = str(response.description);
      const content = contentShapes(doc, response);
      lines.push(`- ${status}${note ? `: ${note}` : ""}${content ? `. ${content}` : ""}`);
    }
  }
  return lines;
}

/** A parameter's limits, which a request breaks with a 400: `default 10, 1–100`. */
function constraints(schema: unknown): string {
  if (!isObject(schema)) return "";
  const parts: string[] = [];
  if (schema.default !== undefined) parts.push(`default ${JSON.stringify(schema.default)}`);
  const min = typeof schema.minimum === "number" ? schema.minimum : undefined;
  const max = typeof schema.maximum === "number" ? schema.maximum : undefined;
  if (min !== undefined && max !== undefined) parts.push(`${min}–${max}`);
  else if (min !== undefined) parts.push(`at least ${min}`);
  else if (max !== undefined) parts.push(`at most ${max}`);
  const pattern = str(schema.pattern);
  if (pattern) parts.push(`matches \`${pattern}\``);
  if (schema.example !== undefined) parts.push(`e.g. ${JSON.stringify(schema.example)}`);
  return parts.join(", ").slice(0, 300);
}

function requestBody(doc: Json, operation: Json, params: Json[]): string | undefined {
  const body = resolve(doc, operation.requestBody);
  if (isObject(body)) {
    const content = contentShapes(doc, body);
    if (!content) return undefined;
    return `Request body${body.required === true ? " (required)" : ""}: ${content}`;
  }
  const swagger = params.find((p) => p.in === "body");
  if (swagger === undefined) return undefined;
  return `Request body${swagger.required === true ? " (required)" : ""}: ${shape(doc, swagger.schema, 1, [])}`;
}

/** `application/json` → shape, for each media type of a response or request body. */
function contentShapes(doc: Json, holder: Json): string {
  if (isObject(holder.content)) {
    return Object.entries(holder.content)
      .map(([type, media]) => {
        const schema = isObject(media) ? media.schema : undefined;
        return schema === undefined ? `\`${type}\`` : `\`${type}\`: ${shape(doc, schema, 1, [])}`;
      })
      .join("; ");
  }
  // Swagger 2.0: the schema sits on the response.
  return holder.schema === undefined ? "" : shape(doc, holder.schema, 1, []);
}

/** A schema written out compactly, TypeScript-style: `{ id: string, tags?: string[] }`. */
export function shape(doc: Json, raw: unknown, depth: number, seen: string[]): string {
  const text = shapeOf(doc, raw, depth, seen);
  return text.length > MAX_SHAPE_CHARS ? `${text.slice(0, MAX_SHAPE_CHARS)}…` : text;
}

function shapeOf(doc: Json, raw: unknown, depth: number, seen: string[]): string {
  if (!isObject(raw)) return "unknown";
  const ref = str(raw.$ref);
  if (ref !== undefined) {
    const name = ref.split("/").at(-1) ?? ref;
    if (seen.includes(ref) || depth > MAX_DEPTH) return name;
    return shapeOf(doc, resolve(doc, raw), depth, [...seen, ref]);
  }
  const nullable = raw.nullable === true ? " | null" : "";
  for (const key of ["oneOf", "anyOf"] as const) {
    const options = list(raw[key]);
    if (options.length > 0) {
      return options.map((o) => shapeOf(doc, o, depth, seen)).join(" | ") + nullable;
    }
  }
  const parts = list(raw.allOf);
  if (parts.length > 0) {
    const merged: Json = { type: "object", properties: {}, required: [] };
    for (const part of parts) {
      const resolved = resolve(doc, part);
      if (!isObject(resolved)) continue;
      Object.assign(
        merged.properties as Json,
        isObject(resolved.properties) ? resolved.properties : {},
      );
      (merged.required as unknown[]).push(...list(resolved.required));
    }
    return shapeOf(doc, merged, depth, seen) + nullable;
  }

  const values = list(raw.enum);
  if (values.length > 0) {
    const shown = values.slice(0, MAX_ENUM).map((v) => JSON.stringify(v));
    const more = values.length > MAX_ENUM ? ` | … (${values.length - MAX_ENUM} more)` : "";
    return `${shown.join(" | ")}${more}${nullable}`;
  }

  const types = Array.isArray(raw.type)
    ? raw.type.filter((t) => typeof t === "string")
    : [raw.type];
  const type = types.find((t) => t !== "null");
  const orNull = types.includes("null") ? " | null" : nullable;
  if (type === "array" || raw.items !== undefined) {
    const item = shapeOf(doc, raw.items, depth + 1, seen);
    return `${isUnion(item) ? `(${item})` : item}[]${orNull}`;
  }
  if (type === "object" || isObject(raw.properties)) {
    const properties = isObject(raw.properties) ? Object.entries(raw.properties) : [];
    if (properties.length === 0) return `object${orNull}`;
    if (depth > MAX_DEPTH) return `{ … }${orNull}`;
    const required = new Set(list(raw.required));
    const fields = properties
      .slice(0, MAX_PROPERTIES)
      .map(
        ([name, value]) =>
          `${name}${required.has(name) ? "" : "?"}: ${shapeOf(doc, value, depth + 1, seen)}`,
      );
    if (properties.length > MAX_PROPERTIES)
      fields.push(`… ${properties.length - MAX_PROPERTIES} more`);
    return `{ ${fields.join(", ")} }${orNull}`;
  }
  const format = str(raw.format);
  return `${typeof type === "string" ? type : "unknown"}${format ? ` (${format})` : ""}${orNull}`;
}

/** True for `a | b` at the top level; `{ a: b | null }` is an object, not a union. */
function isUnion(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") depth--;
    else if (depth === 0 && text.startsWith(" | ", i)) return true;
  }
  return false;
}

/** Follows a local `$ref` (`#/components/schemas/X`); anything else comes back as it is. */
function resolve(doc: Json, value: unknown, hops = 0): unknown {
  if (!isObject(value) || typeof value.$ref !== "string" || hops > 10) return value;
  const ref = value.$ref;
  if (!ref.startsWith("#/")) return value;
  let node: unknown = doc;
  for (const segment of ref.slice(2).split("/")) {
    const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
    node = isObject(node) ? node[key] : undefined;
  }
  return node === undefined ? value : resolve(doc, node, hops + 1);
}

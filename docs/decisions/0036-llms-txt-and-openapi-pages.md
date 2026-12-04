# 0036. The llms.txt and OpenAPI documents as docs pages

- Status: accepted
- Date: 2026-12-04
- Amends: [0029](0029-docs-reader.md), [0034](0034-check-command.md)

## Context

Phase 3 needs a real target where a cheap model fails and a fix can be measured. Step 3.1 looked for keyless APIs that such a model is unlikely to know. Three good candidates came up, and the docs reader of ADR 0029 couldn't use two of them:

| Site | What it publishes | Reader before this ADR |
|---|---|---|
| esimadvice.com/developers | `llms.txt`, `llms-full.txt`, `openapi.json`, one server-rendered page | 1 page (the HTML page) |
| api.eyewallanalytics.com | `llms.txt`, `openapi.json`, `/docs` (Scalar, rendered with JavaScript) | `DOCS_UNREADABLE` |
| api.forlab.io/docs | root `llms.txt`, `/geo/v1/openapi.json`, `/docs/geo` (Scalar) | `DOCS_UNREADABLE` |

There were three causes:

1. **The `llms.txt` was only a list of links.** Its own text was never a page. On these sites it holds the base URL, how authentication works, the limits and the licence: the overview written for models.
2. **OpenAPI documents weren't pages.** `openapi.json` came back as "not a docs page (application/json)". The API reference lives there, and the page that shows it (Scalar, Redoc, Swagger UI) draws it in the browser with JavaScript, which the reader can't run.
3. **The spec sits outside the docs path.** ForLab's docs are at `/docs` but its spec is at `/geo/v1/openapi.json`, which the scope rule left out.

API-first products often publish their docs this way, so this isn't limited to three sites. A fourth problem appeared once EyeWall could be read. Its docs root is the whole host (`https://api.eyewallanalytics.com/`), and the API is on that host too. So `docsPagesRead` (ADR 0034) counted every successful API call as a docs page read.

## Decision

**The `llms.txt` is a page.** When the reader finds an `llms.txt` (the folder first, then the site root, as before) that isn't an HTML shell, its text becomes the first page, as markdown. Its title comes from its first `#` heading, or is `llms.txt` if there isn't one. It counts against `--max-pages` and is subject to `robots.txt` like any other page. Its links are still used to discover pages, but only when some of them are in scope. If none are, discovery falls back to the sitemap or to links, as before. The root `llms.txt` is read even when the start URL is a subfolder: it is one page, written for models, on the same site.

**OpenAPI documents are pages.** A response is tried as OpenAPI when its content type contains `json` or `yaml`, or its file name looks like a spec (`openapi*.json`, `swagger*.yaml`, …). It is parsed as JSON first, then as YAML with at most 100 aliases (an alias bomb is refused rather than expanded). It counts only if it has an `openapi` or `swagger` version string and a `paths` object. If it qualifies, `core/src/docs/openapi.ts` writes it out as markdown, as a page with the new `format: "openapi"`:

- `# title`, the spec and API versions, and the description;
- **Servers.** Relative URLs are resolved against where the spec was read, so the real host is in the text. Swagger 2.0 builds them from `host`, `basePath` and `schemes`;
- **Authentication**, from `securitySchemes` (3.x) or `securityDefinitions` (2.0);
- **One `## METHOD /path` section per operation:** summary, description, deprecation, parameters (path-level ones merged in, operation ones override) with their limits (default, minimum and maximum, pattern, example: what a request breaks with a 400), request body, and each response with its schema.

Schemas are written TypeScript-style, for example `{ id: string (uuid), wind?: number | null, track?: Point[] }`. Local `$ref`s are followed. A cycle, or anything deeper than 3 levels, shows by name only. At most 10 enum values and 25 properties are shown, and at most 1,500 characters per schema. The planner's page index lists `##` headings, so each operation shows up there.

Left out: descriptions and examples of schema properties, limits inside schemas, `tags`, `operationId` and webhooks. The written-out page is for the generator (and later, the analyzer's evidence). The agents in the sandbox fetch the real spec, so nothing is hidden from them.

**Specs are found where pages point at them.** On every HTML page the reader reads, any quoted string ending in a spec-like file name counts as a link to the spec. That covers a plain link, Scalar's `data-url` or `data-openapi-url`, Redoc's `spec-url`, and the `"url"` in an inline script that configures the reference. This is how a page that only renders with JavaScript still leads to its content.

**A spec may be anywhere on the docs origin.** `DocsScope.admits(url)` accepts what `contains` does, plus a spec-like URL on the same origin. Everything else is unchanged: another origin is never fetched, and redirects are still handled by hand. A JSON file outside the docs path that turns out not to be a spec is skipped as outside the docs.

**Docs pages read, made stricter.** A docs page read is now a **GET** with a 2xx response on the docs host that is one of:

- at or under the docs root, served as a page: HTML, markdown, plain text or XHTML, or with no content type;
- an `llms.txt` or `llms-full.txt` anywhere on the host (as before);
- a spec-like URL anywhere on the host.

The proxy keeps headers in the server's casing, so the content-type lookup ignores case. An API's JSON answers, its images and its POSTs no longer count as reading docs.

**No new dependencies.** `yaml` 2.9.1 was already a dependency of core.

## Alternatives considered

- **A headless browser for JavaScript-rendered pages.** ADR 0029 turned this down, and the reason still holds: hundreds of MB of Chromium. Here the content isn't in the page anyway. Scalar renders the spec, so reading the spec directly gives the same information without the browser, as data rather than layout.
- **Putting the raw JSON into the prompt.** EyeWall's spec is 97,383 characters as JSON and 44,453 written out, 2.2× shorter. The generator shares 120,000 characters between the pages a task cites, so compact text leaves room for more pages. Markdown also keeps the page index (headings) working.
- **An OpenAPI library (`@apidevtools/swagger-parser`, `openapi-types`).** These validate and dereference specs fully. We only need a readable summary, and full dereferencing expands cycles, which is the opposite of what a prompt needs. About 300 lines of our own code handle 2.0, 3.0 and 3.1, and refs, `allOf`, `oneOf` and nullable types, with caps on size.
- **Widening the scope to the whole origin.** That would pull in marketing pages and blogs, which ADR 0029 rejected. Only specs get the exception, because they are the reference itself and they often live under the API's path.
- **Following specs on other origins** (e.g. docs at `docs.x.com`, spec at `api.x.com`). Not done, for the same reason redirects to other origins aren't followed: a link on a page must not be able to send the reader to another host. If this turns out to be common, it could be an explicit `--spec <url>` flag the user gives.
- **Counting docs reads by path only, with the API's paths excluded.** We don't know the API's paths in general. The content type tells a page from a data answer without knowing them.

## Consequences

- EyeWall and ForLab can now be read (an `llms.txt` page plus an `openapi` page each), and esimadvice goes from 1 page to 3. All three can be Phase 3 targets.
- `DocsPage.format` gains `openapi`. Page maps written before this ADR still parse, because the old values are unchanged.
- A site with an `llms.txt` now always has one extra page, which counts toward `--max-pages`.
- The generator can cite the spec page as a docs page, and the agents can read it. Reading `openapi.json` counts as reading docs, which is true: it is the reference.
- A spec over 2 MB (the page limit) is still skipped. The written-out text of a very large spec may take much of a task's share of the prompt. The caps on schema size limit this, but not the number of operations.
- `docsPagesRead` stopped counting API traffic. Checks recorded before this change on docs that sit at the root of an API host overstated docs reads, and nothing has been published from such checks yet.

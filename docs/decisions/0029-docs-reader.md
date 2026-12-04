# 0029. Reading a docs site into a page map

- Status: accepted
- Date: 2026-12-04

## Context

`shakedown check <url>` starts from nothing but a docs URL. The task generator (2.3) needs that site's pages as text it can quote and cite. Phase 3 needs to know which pages exist, so it can tell which ones the agents read.

Docs sites differ a lot. We looked at four before designing the reader:

| Site | `llms.txt` | Pages as `.md` | `sitemap.xml` | Notes |
|---|---|---|---|---|
| Resend (Mintlify) | yes, at `/docs/llms.txt` | yes | yes | |
| Stripe | yes | yes | yes, named in `robots.txt` | `robots.txt` has `Content-Signal: ai-input=yes` |
| Docusaurus | no | no | yes | Old versions (`/docs/2.x/…`) come first in the sitemap |
| Open-Meteo | no | no | no | Only links |

The plan named `linkedom`, `@mozilla/readability` and `turndown`. Before adding them, we ran Readability and a plain "take `<main>`" extractor on those four pages:

| Page | Code blocks on the page | Readability kept | `<main>` kept |
|---|---|---|---|
| Resend, Node.js quickstart | 6 | 1 (489 characters of ~16,000) | 6 |
| Docusaurus, Installation | 24 | 12 | 24 |
| Stripe, Create a customer | 6 | 6 | 6 |
| Open-Meteo, Air Quality API | 2 | 2 | 2 |

Readability is built for news articles. On docs pages it throws away exactly what coding agents need: the code samples.

## Decision

`readDocs(startUrl)` in `core/src/docs/` returns a `PageMap` (`schemas/src/docs.ts`). For each page it records the URL, title, markdown, format and content hash. The map also says how the pages were found, which pages were skipped and why, and whether the page limit cut the list short.

**Scope.** Only pages on the start URL's origin, at or under its path, are read. `https://resend.com/docs` covers `/docs` and `/docs/…`, but not `/pricing`. A redirect to another origin is never followed: redirects are handled by hand, and the request to the other site is never made. A redirect that lands outside the path is skipped. So a link in someone's `llms.txt` can't send Shakedown to an internal address or another site.

**Finding pages,** first match wins:

1. **`llms.txt`.** First in the start URL's folder, then at the site root, filtered to the scope. This is the author's own list, read in the author's order. The start page itself isn't added, because it's usually the HTML twin of a listed `.md` page.
2. **Sitemap.** The sitemaps named in `robots.txt`, else `sitemap.xml` in the folder or at the root. Sitemap indexes are followed up to 20 sitemaps. The start page is read first, and the pages its own links point to (its navigation) come next, then the rest of the sitemap.
3. **Links.** Breadth-first from the start page.

In every mode, URLs whose path below the start URL has a version-like segment (`3.8.1`, `2.x`, `v2`, `next`, `canary`, `nightly`) go to the back of the queue. Pointing the start URL at a version makes that version current.

An `llms.txt` or sitemap answered with HTML is ignored. Single-page apps answer every path with their HTML shell and a 200.

**Reading a page.** Requests ask for `text/markdown` first. Markdown is used as served. HTML is cut down to `<main>`, else `<article>`, else `[role=main]`, else `<body>`. Then navigation, footers, sidebars, scripts, buttons and heading permalinks are removed, links are made absolute, and `turndown` converts what's left.

`<header>` is kept inside `<main>`, because that's where Docusaurus puts the `<h1>`. Two of turndown's rules are replaced:
- **Code blocks** take their language from `<code>` or `<pre>`, and the fence is always longer than any run of backticks inside.
- **Tables** become pipe tables when no cell is merged. A table with merged or nested cells is kept as HTML, with only `href`, `src`, `alt`, `colspan` and `rowspan`. Turndown alone flattens tables into run-on text, and API parameter tables matter.

A page with no text after extraction is skipped with "may only render with JavaScript". Two links to the same final URL, or to identical content, keep the first in discovery order. Duplicates are removed after all reads finish, so the result doesn't depend on which response came back first.

**Politeness and limits.**
- **Identification:** the reader sends `User-Agent: Shakedown/<version> (+https://github.com/suyashpradhan/shakedown)`.
- **`robots.txt`:** honoured under RFC 9309 (our group over `*`, longest match, Allow wins ties). If its `Content-Signal` says `ai-input=no`, the whole site is refused with `DOCS_UNREADABLE`: reading docs to generate tasks is AI input.
- **Defaults:** 50 pages (at most 1000), 4 requests at a time, 15 s and 2 MB per page. `llms.txt`, sitemaps and `robots.txt` may be up to 10 MB.
- **Failures:** one page failing is recorded in `skipped` and the others carry on. If no page could be read, the result is `DOCS_UNREADABLE`.

**Dependencies:** `linkedom` 0.18.15 (ISC) parses HTML for selection and cleanup. `turndown` 7.2.5 (MIT) converts HTML to markdown, with `@types/turndown` for development. Both are pinned exactly.

## Alternatives considered

- **Readability as the extractor.** It's the plan's choice, but it failed on two of the four sites, as the table above shows.
- **jsdom instead of linkedom.** It's more complete, but much heavier and slower, and we only need selectors and node removal.
- **Rendering pages in a headless browser.** That would read JavaScript-only docs. It would also add Chromium (hundreds of MB) for the minority of sites that need it. We report those pages as skipped with the reason instead. A user can still write tasks by hand.
- **Probing `<url>.md` for every page.** Mintlify and Stripe serve it, but on other sites it doubles the requests and mostly returns 404s. Sites that have markdown list it in their `llms.txt`, which we read first. We also ask for markdown in `Accept`.
- **turndown-plugin-gfm for tables.** It's another dependency, last released years ago. Our rule is about 40 lines and handles merged cells, which the plugin doesn't.
- **Scope by origin only.** For `resend.com/docs` that would pull in the marketing site, so the path prefix matters.

## Consequences

- `generate` and `check` get the same page map whatever the docs platform. A content hash per page lets later phases tell which pages changed.
- The start URL is what the user says it is. Pointing at one page (`/docs/quickstart`) reads only that page and its children. The CLI help will say to give the docs root.
- Docs that render only with JavaScript come back mostly empty and get a clear error. If that turns out to be common, a headless-browser mode is the follow-up, not a default.
- The page map isn't saved yet. `generate` (2.4) will store it next to the tasks it produced.

## Changes after ADR 0036

- An `llms.txt` is also read as a page, first, and its links are used only when some are in scope.
- OpenAPI and Swagger documents (JSON or YAML) are pages too, written out as markdown with `format: "openapi"`. They are found wherever a page points at one, scripts included, so docs that render a spec with JavaScript can now be read.
- A spec may sit anywhere on the docs origin, not only under the start path. Other origins are still never fetched.

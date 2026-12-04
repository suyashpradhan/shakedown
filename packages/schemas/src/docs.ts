import { z } from "zod";
import { SchemaVersionField, Sha256Schema, TimestampSchema } from "./common.js";

/** An absolute `http:` or `https:` URL. */
export const HttpUrlSchema = z.url({ protocol: /^https?$/, error: "expected an http(s) URL" });

/**
 * How the docs reader found the list of pages:
 *
 * - `llms.txt`: the site publishes one (https://llmstxt.org), the author's own list.
 * - `sitemap`: `sitemap.xml`, or the sitemaps named in `robots.txt`.
 * - `links`: neither exists, so links were followed from the start page.
 */
export const DocsDiscoverySchema = z.enum(["llms.txt", "sitemap", "links"]);
export type DocsDiscovery = z.infer<typeof DocsDiscoverySchema>;

/** One docs page, as markdown. */
export const DocsPageSchema = z.strictObject({
  /** Where the page ended up, after redirects, without a `#fragment`. */
  url: HttpUrlSchema,
  title: z.string(),
  /**
   * What the server sent: `markdown` is used as it is (an `llms.txt` too);
   * `html` is cut down to the page's main content and converted; `openapi` is
   * an OpenAPI or Swagger document (JSON or YAML), written out as markdown.
   */
  format: z.enum(["markdown", "html", "openapi"]),
  markdown: z.string(),
  /** SHA-256 of `markdown`. Tells a changed page from an unchanged one. */
  hash: Sha256Schema,
});
export type DocsPage = z.infer<typeof DocsPageSchema>;

/** A page that was found but not read, and why. */
export const SkippedPageSchema = z.strictObject({
  url: z.string(),
  reason: z.string(),
});
export type SkippedPage = z.infer<typeof SkippedPageSchema>;

/**
 * Everything the docs reader read from one docs site. Pages keep the order
 * they were found in, with the start page first.
 */
export const PageMapSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  /** The URL the user gave. Pages outside it (another origin, or above its path) are not read. */
  startUrl: HttpUrlSchema,
  readAt: TimestampSchema,
  discovery: DocsDiscoverySchema,
  pages: z.array(DocsPageSchema),
  skipped: z.array(SkippedPageSchema),
  /** True if more pages were found than the page limit allowed. */
  truncated: z.boolean(),
});
export type PageMap = z.infer<typeof PageMapSchema>;

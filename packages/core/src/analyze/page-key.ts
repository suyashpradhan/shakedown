/**
 * A docs page's identity for matching: host and path, lowercased, without a
 * trailing slash, a `.md`/`.mdx` extension or a final `/index`. So
 * `https://x.dev/guide/` and `https://x.dev/guide.md` are the same page.
 * Query and fragment are dropped. A string that isn't a URL is its own key.
 */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname
      .replace(/\/+$/, "")
      .replace(/\.mdx?$/, "")
      .replace(/\/index$/, "");
    return `${u.host}${path}`.toLowerCase();
  } catch {
    return url;
  }
}

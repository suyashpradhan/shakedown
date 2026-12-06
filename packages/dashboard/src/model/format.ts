// How numbers read on every page. A missing value is an em dash, never 0 or NaN.

export const NONE = "—";

/** 0.6667 → "67%"; null → "—". */
export function percent(rate: number | null | undefined): string {
  return rate === null || rate === undefined ? NONE : `${Math.round(rate * 100)}%`;
}

/** Dollars, to four places below a dollar so cheap runs don't all read "$0.00". */
export function usd(amount: number | null | undefined): string {
  if (amount === null || amount === undefined) return NONE;
  return amount < 1 ? `$${amount.toFixed(4)}` : `$${amount.toFixed(2)}`;
}

/** 65_000 → "1m 05s", as the CLI prints it. */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return NONE;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** An ISO time as "2026-12-04 16:01", in the viewer's time zone. */
export function when(iso: string | undefined): string {
  if (!iso) return NONE;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return NONE;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "https://open-meteo.com/en/docs" → "open-meteo.com/en/docs". */
export function site(url: string | undefined): string {
  if (!url) return NONE;
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

/**
 * A link target only when it's a web address. Some links come from a model's
 * answer, and a `javascript:` URL must never become a link.
 */
export function webHref(url: string): string | undefined {
  return /^https?:\/\//i.test(url) ? url : undefined;
}

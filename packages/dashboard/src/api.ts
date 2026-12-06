import type { ReportBundle, ReportListing, RunDetail, ShareBundle } from "@shakedown-dev/schemas";

// The thin data layer (ADR 0051): the only code that talks to a server. Pages
// take a report bundle as props; `source.ts` decides where it comes from:
// `shakedown view`'s API, or one share bundle (ADR 0059).

/** An answer from the API that wasn't a success: its JSON error, or what went wrong reaching it. */
export class ApiError extends Error {
  readonly status: number;
  readonly hint: string | undefined;

  constructor(message: string, status: number, hint?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.hint = hint;
  }
}

interface ErrorBody {
  error?: { message?: unknown; hint?: unknown };
}

/** What to say when the server can't be reached at all. */
interface Unreachable {
  message: string;
  hint: string;
}

const VIEW_UNREACHABLE: Unreachable = {
  message: "can't reach shakedown view",
  hint: "Is it still running? Start it again with: shakedown view",
};

async function getJson<T>(path: string, unreachable: Unreachable = VIEW_UNREACHABLE): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { headers: { accept: "application/json" } });
  } catch {
    throw new ApiError(unreachable.message, 0, unreachable.hint);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = (body as ErrorBody | null)?.error;
    throw new ApiError(
      typeof error?.message === "string" ? error.message : `the server answered ${res.status}`,
      res.status,
      typeof error?.hint === "string" ? error.hint : undefined,
    );
  }
  return body as T;
}

/** Every check, newest first. */
export async function fetchReports(): Promise<ReportListing[]> {
  return (await getJson<{ reports: ReportListing[] }>("/api/reports")).reports;
}

/** One check's report bundle. */
export function fetchReport(checkId: string): Promise<ReportBundle> {
  return getJson<ReportBundle>(`/api/reports/${encodeURIComponent(checkId)}`);
}

/** Everything saved for one run: its steps, requests, diff and verdict. */
export function fetchRun(runId: string): Promise<RunDetail> {
  return getJson<RunDetail>(`/api/runs/${encodeURIComponent(runId)}`);
}

/**
 * A shared report's bundle. Checked only for its kind and version: the server
 * that stored it validated it in full.
 */
export async function fetchShare(url: string): Promise<ShareBundle> {
  const body = await getJson<unknown>(url, {
    message: "can't load this shared report",
    hint: "Check your connection, then reload the page.",
  });
  const share = body as Partial<ShareBundle> | null;
  if (share?.kind !== "shakedown-share" || share.schemaVersion !== 1) {
    throw new ApiError("this isn't a Shakedown shared report this page can show", 0);
  }
  return body as ShareBundle;
}

import type { ReportBundle, ReportListing, RunDetail } from "@shakedown-dev/schemas";

// The thin data layer (ADR 0051): the only code that knows the dashboard is
// served by `shakedown view`. Pages take a report bundle as props; a hosted
// share page can hand them an uploaded bundle instead.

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

async function getJson<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { headers: { accept: "application/json" } });
  } catch {
    throw new ApiError(
      "can't reach shakedown view",
      0,
      "Is it still running? Start it again with: shakedown view",
    );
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

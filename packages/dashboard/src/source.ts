import type { ReportBundle, ReportListing, RunDetail, ShareBundle } from "@shakedown-dev/schemas";
import { createContext, useContext } from "react";
import { ApiError, fetchReport, fetchReports, fetchRun, fetchShare } from "./api.js";

// Where the dashboard's data comes from (ADR 0059). One build serves both:
//
// - Locally, `shakedown view`'s API: every check, one request per check and run.
// - On a share page, one share bundle: a check and every run it links to. The
//   server that serves the page names the bundle's URL in a meta tag, and the
//   pages live under the bundle's folder: `/s/<id>/bundle.json` gives pages at
//   `/s/<id>/checks/<checkId>/…`.

/** The meta tag a share page's index.html carries. Its `content` is the bundle's path, from the root. */
export const SHARE_META = "shakedown-share";

interface Reader {
  /** Every check, newest first. */
  reports(): Promise<ReportListing[]>;
  report(checkId: string): Promise<ReportBundle>;
  run(runId: string): Promise<RunDetail>;
}

export interface LocalSource extends Reader {
  kind: "local";
}

export interface ShareSource extends Reader {
  kind: "share";
  /** The folder the pages live under, for the router. */
  basepath: string;
  /** The whole bundle, fetched once. */
  share(): Promise<ShareBundle>;
}

export type DataSource = LocalSource | ShareSource;

export const localSource: LocalSource = {
  kind: "local",
  reports: fetchReports,
  report: fetchReport,
  run: fetchRun,
};

/**
 * A source that reads everything from one share bundle. It's fetched once, on
 * first use; a failed fetch is tried again next time instead of being kept.
 */
export function shareSource(
  url: string,
  load: (url: string) => Promise<ShareBundle> = fetchShare,
): ShareSource {
  let pending: Promise<ShareBundle> | undefined;
  const share = () => {
    pending ??= load(url).catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
  return {
    kind: "share",
    basepath: shareBasepath(url),
    share,
    reports: async () => [listingOf((await share()).report)],
    report: async (checkId) => {
      const { report } = await share();
      if (report.checkId !== checkId) {
        throw new ApiError(`this shared report holds check ${report.checkId}, not ${checkId}`, 404);
      }
      return report;
    },
    run: async (runId) => runFrom(await share(), runId),
  };
}

/** One run of a share bundle, or why it isn't there. */
export function runFrom(bundle: ShareBundle, runId: string): RunDetail {
  const run = bundle.runs.find((r) => r.runId === runId);
  if (run) return run;
  if (bundle.omitted.unreadableRuns.includes(runId)) {
    throw new ApiError(
      "this run wasn't included in the shared report",
      404,
      "Its files were missing on the machine it was shared from.",
    );
  }
  throw new ApiError(`this shared report has no run ${runId}`, 404);
}

/** The listing entry for the one check a share holds: enough for the home page to open it. */
function listingOf(report: ReportBundle): ReportListing {
  return {
    checkId: report.checkId,
    startUrl: report.check.startUrl,
    startedAt: report.check.startedAt,
  };
}

/** `/s/abc/bundle.json` → `/s/abc`; `/bundle.json` → `/`. */
export function shareBasepath(url: string): string {
  const path = new URL(url, "http://share.invalid/").pathname;
  const folder = path.slice(0, path.lastIndexOf("/"));
  return folder === "" ? "/" : folder;
}

/** The share bundle the page names, or the local API when it names none. */
export function readSource(doc: Document): DataSource {
  const url = doc.querySelector<HTMLMetaElement>(`meta[name="${SHARE_META}"]`)?.content;
  return url ? shareSource(url) : localSource;
}

export const SourceContext = createContext<DataSource>(localSource);

export function useSource(): DataSource {
  return useContext(SourceContext);
}

/** The share source on a share page, null in the local dashboard. */
export function useShare(): ShareSource | null {
  const source = useSource();
  return source.kind === "share" ? source : null;
}

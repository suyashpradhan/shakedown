import type { ReportBundle, ReportListing, RunDetail, ShareBundle } from "@shakedown-dev/schemas";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  makeQueryClient,
  makeRouter,
  reportQuery,
  reportsQuery,
  runQuery,
  shareQuery,
} from "../router.js";
import { localSource, SourceContext, shareSource } from "../source.js";

// Rendering to HTML in Node: what a page shows for given data. Clicks and keys
// are left to the Playwright smoke test (ADR 0051).

/** The whole app at `path`, with the API's answers already loaded. */
export async function renderApp(
  path: string,
  data: {
    reports?: ReportListing[];
    report?: ReportBundle;
    /** More reports, for pages that load two (Compare). */
    others?: ReportBundle[];
    run?: RunDetail;
  } = {},
): Promise<string> {
  const queries = makeQueryClient();
  if (data.reports) queries.setQueryData(reportsQuery(localSource).queryKey, data.reports);
  for (const report of [data.report, ...(data.others ?? [])]) {
    if (report) queries.setQueryData(reportQuery(localSource, report.checkId).queryKey, report);
  }
  if (data.run) queries.setQueryData(runQuery(localSource, data.run.runId).queryKey, data.run);
  const router = makeRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  return renderToStaticMarkup(
    <QueryClientProvider client={queries}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** Where share pages live in these tests: the bundle at `/s/abc123/bundle.json`. */
export const SHARE_URL = "/s/abc123/bundle.json";
export const SHARE_BASE = "/s/abc123";

/**
 * The whole app as a share page at `path` (under SHARE_BASE), with the bundle
 * already loaded: the same queries the share source answers, filled from it.
 */
export async function renderShare(path: string, share: ShareBundle): Promise<string> {
  const source = shareSource(SHARE_URL, async () => share);
  const queries = makeQueryClient();
  queries.setQueryData(shareQuery(source).queryKey, share);
  queries.setQueryData(reportsQuery(source).queryKey, await source.reports());
  queries.setQueryData(reportQuery(source, share.report.checkId).queryKey, share.report);
  for (const run of share.runs) queries.setQueryData(runQuery(source, run.runId).queryKey, run);
  const router = makeRouter(createMemoryHistory({ initialEntries: [path] }), source.basepath);
  await router.load();
  return renderToStaticMarkup(
    <SourceContext.Provider value={source}>
      <QueryClientProvider client={queries}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </SourceContext.Provider>,
  );
}

/** One page on its own, as a share page would render it: props only, no API. */
export async function renderPage(page: ReactElement): Promise<string> {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

/** The page's text, without tags, with runs of white space as one space. */
export function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

import type { ReportBundle, ReportListing, RunDetail } from "@shakedown-dev/schemas";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { makeQueryClient, makeRouter, reportQuery, reportsQuery, runQuery } from "../router.js";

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
  if (data.reports) queries.setQueryData(reportsQuery.queryKey, data.reports);
  for (const report of [data.report, ...(data.others ?? [])]) {
    if (report) queries.setQueryData(reportQuery(report.checkId).queryKey, report);
  }
  if (data.run) queries.setQueryData(runQuery(data.run.runId).queryKey, data.run);
  const router = makeRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  return renderToStaticMarkup(
    <QueryClientProvider client={queries}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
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

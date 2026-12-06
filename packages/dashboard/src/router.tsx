import type { ReportBundle, ReportListing } from "@shakedown-dev/schemas";
import { QueryClient, useQuery } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Navigate,
  Outlet,
  type RouterHistory,
  useLocation,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useEffect } from "react";
import { ApiError } from "./api.js";
import { Keyboard } from "./components/Keyboard.js";
import { defaultPair } from "./model/compare.js";
import { newestReadable } from "./model/derive.js";
import { site, when } from "./model/format.js";
import { TABS } from "./model/keys.js";
import { ComparePage } from "./pages/Compare.js";
import { ExperimentsPage } from "./pages/Experiments.js";
import { FindingsPage } from "./pages/Findings.js";
import { FixesPage } from "./pages/Fixes.js";
import { CheckHeading, OverviewPage } from "./pages/Overview.js";
import { RunPage } from "./pages/Run.js";
import { TasksPage } from "./pages/Tasks.js";
import { type DataSource, type ShareSource, useShare, useSource } from "./source.js";

// The routes, and the glue between them and the data source (source.ts):
// `shakedown view`'s API, or one share bundle. Pages get plain props;
// everything about loading, errors and URLs lives here.
//
//   /                          → the newest check's overview
//   /checks/<checkId>          → Overview
//   /checks/<checkId>/tasks    → Tasks
//   /checks/<checkId>/runs/<runId> → Run detail
//   /checks/<checkId>/findings → Findings
//   /checks/<checkId>/fixes    → Fixes
//   /checks/<checkId>/experiments → Experiments
//   /compare?a=<checkId>&b=<checkId> → Compare (not on a share page)
//
// On a share page every path is under the bundle's folder (`/s/<id>/checks/…`).

export const reportsQuery = (source: DataSource) =>
  ({ queryKey: ["reports"], queryFn: () => source.reports() }) as const;
export const reportQuery = (source: DataSource, checkId: string) =>
  ({ queryKey: ["report", checkId], queryFn: () => source.report(checkId) }) as const;
export const runQuery = (source: DataSource, runId: string) =>
  ({ queryKey: ["run", runId], queryFn: () => source.run(runId) }) as const;
export const shareQuery = (source: ShareSource) =>
  ({ queryKey: ["share"], queryFn: () => source.share() }) as const;

const useReports = () => useQuery(reportsQuery(useSource()));
const useReport = (checkId: string) => useQuery(reportQuery(useSource(), checkId));

const rootRoute = createRootRoute({ component: Root });

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: Home });

const checkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/checks/$checkId",
  component: CheckLayout,
});

const overviewRoute = createRoute({
  getParentRoute: () => checkRoute,
  path: "/",
  component: function OverviewRoute() {
    const reports = useReports();
    // A share holds one check: no trend across checks.
    const listing = useShare() === null ? reports.data : undefined;
    return <OverviewPage bundle={useBundle()} {...(listing ? { listing } : {})} />;
  },
});

const tasksRoute = createRoute({
  getParentRoute: () => checkRoute,
  path: "/tasks",
  component: () => <TasksPage bundle={useBundle()} />,
});

const findingsRoute = createRoute({
  getParentRoute: () => checkRoute,
  path: "/findings",
  component: () => <FindingsPage bundle={useBundle()} />,
});

const fixesRoute = createRoute({
  getParentRoute: () => checkRoute,
  path: "/fixes",
  component: () => <FixesPage bundle={useBundle()} />,
});

const experimentsRoute = createRoute({
  getParentRoute: () => checkRoute,
  path: "/experiments",
  component: () => <ExperimentsPage bundle={useBundle()} />,
});

const runRoute = createRoute({
  getParentRoute: () => checkRoute,
  path: "/runs/$runId",
  component: function RunRoute() {
    const bundle = useBundle();
    const { runId } = runRoute.useParams();
    const run = useQuery(runQuery(useSource(), runId));
    useFragment(run.isSuccess);
    if (run.isPending) return <Loading />;
    if (run.isError) return <ErrorBox error={run.error} />;
    return <RunPage bundle={bundle} run={run.data} />;
  },
});

interface CompareSearch {
  a?: string;
  b?: string;
}

const compareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/compare",
  validateSearch: (search: Record<string, unknown>): CompareSearch => ({
    ...(typeof search.a === "string" ? { a: search.a } : {}),
    ...(typeof search.b === "string" ? { b: search.b } : {}),
  }),
  component: CompareRoute,
});

export const routeTree = rootRoute.addChildren([
  indexRoute,
  compareRoute,
  checkRoute.addChildren([
    overviewRoute,
    tasksRoute,
    findingsRoute,
    fixesRoute,
    experimentsRoute,
    runRoute,
  ]),
]);

/** `basepath` is where the pages live: a share page's folder, `/` locally. */
export function makeRouter(history?: RouterHistory, basepath?: string) {
  return createRouter({
    routeTree,
    ...(history ? { history } : {}),
    ...(basepath ? { basepath } : {}),
    defaultNotFoundComponent: NotFound,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      // The files change only when a command writes them; refetch when the tab is
      // focused again, not on a timer. A missing check won't appear by retrying.
      queries: { retry: false, staleTime: 5_000, refetchOnWindowFocus: true },
    },
  });
}

const BundleContext = createContext<ReportBundle | null>(null);

function useBundle(): ReportBundle {
  const bundle = useContext(BundleContext);
  if (!bundle) throw new Error("a check page was rendered outside its check");
  return bundle;
}

function Root() {
  const reports = useReports();
  const share = useShare();
  return (
    <div className="min-h-screen">
      <header className="flex items-center gap-4 border-b border-line px-4 py-2">
        <Link to="/" className="font-mono text-sm font-semibold tracking-tight">
          <span className="text-accent">▌</span>shakedown
        </Link>
        {share ? (
          <span className="font-mono text-xs text-dim">Shared report</span>
        ) : (
          <>
            {reports.data && reports.data.length > 0 ? (
              <CheckPicker reports={reports.data} />
            ) : null}
            <Link
              to="/compare"
              className="font-mono text-xs text-dim hover:text-fg"
              activeProps={{ className: "!text-fg" }}
            >
              Compare
            </Link>
          </>
        )}
      </header>
      {share ? <ShareBanner source={share} /> : null}
      <main className="mx-auto max-w-6xl px-4 py-4">
        <Outlet />
      </main>
      <Keyboard />
    </div>
  );
}

/** What a share page says about itself: when it was made, and what was taken out. */
function ShareBanner({ source }: { source: ShareSource }) {
  const share = useQuery(shareQuery(source));
  if (!share.data) return null;
  return (
    <p className="border-b border-line px-4 py-1.5 font-mono text-xs text-dim">
      Shared {when(share.data.createdAt)} with Shakedown {share.data.shakedownVersion}. Keys,
      tokens, emails and local paths were redacted, and the agents' calls to their model provider
      keep only their method, address, status and time.
    </p>
  );
}

function CompareRoute() {
  if (useShare()) {
    return (
      <Message title="Compare isn't available here">
        Compare needs two checks, and a shared report holds one.{" "}
        <Link to="/" className="text-fg hover:text-accent">
          Go to the shared check
        </Link>
      </Message>
    );
  }
  return <CompareLocal />;
}

function CompareLocal() {
  const { a, b } = compareRoute.useSearch();
  const reports = useReports();
  if (reports.isPending) return <Loading />;
  if (reports.isError) return <ErrorBox error={reports.error} />;
  if (a === undefined || b === undefined) {
    const pair = defaultPair(reports.data);
    if (pair === undefined) {
      return (
        <Message title="Nothing to compare yet">
          Compare needs two checks that can be read. Run another, for example after changing the
          docs:{" "}
          <code className="bg-line px-1.5 py-0.5 font-mono text-xs">
            shakedown check &lt;docs url&gt;
          </code>
        </Message>
      );
    }
    return <Navigate to="/compare" search={pair} replace />;
  }
  return <ComparePicked a={a} b={b} reports={reports.data} />;
}

function ComparePicked(props: { a: string; b: string; reports: readonly ReportListing[] }) {
  const { a, b, reports } = props;
  const navigate = useNavigate();
  const left = useReport(a);
  const right = useReport(b);
  const choose = (side: "a" | "b", checkId: string) => {
    void navigate({ to: "/compare", search: { a, b, [side]: checkId } });
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-dim">
        <h1 className="text-sm text-fg">Compare</h1>
        {(["a", "b"] as const).map((side) => (
          <label key={side} className="flex items-center gap-1.5">
            {side.toUpperCase()}
            <select
              className="max-w-80 border border-line bg-panel px-1.5 py-0.5 text-fg"
              value={props[side]}
              onChange={(e) => choose(side, e.target.value)}
            >
              {reports.map((r) => (
                <option key={r.checkId} value={r.checkId} disabled={r.problem !== undefined}>
                  {r.problem
                    ? `${r.checkId} (unreadable)`
                    : `${when(r.startedAt)}  ${site(r.startUrl)}`}
                </option>
              ))}
            </select>
          </label>
        ))}
        <Link
          to="/compare"
          search={{ a: b, b: a }}
          className="border border-line px-2 py-0.5 hover:text-fg"
        >
          Swap
        </Link>
      </div>
      {a === b ? <p className="text-sm text-dim">A and B are the same check.</p> : null}
      {left.isError ? (
        <ErrorBox error={left.error} />
      ) : right.isError ? (
        <ErrorBox error={right.error} />
      ) : left.isPending || right.isPending ? (
        <Loading />
      ) : (
        <ComparePage a={left.data} b={right.data} />
      )}
    </div>
  );
}

function CheckPicker({ reports }: { reports: readonly ReportListing[] }) {
  const params = useParams({ strict: false });
  const navigate = useNavigate();
  return (
    <label className="flex items-center gap-2 font-mono text-xs text-dim">
      Check
      <select
        className="max-w-96 border border-line bg-panel px-1.5 py-0.5 text-fg"
        value={params.checkId ?? ""}
        onChange={(e) => {
          void navigate({ to: "/checks/$checkId", params: { checkId: e.target.value } });
        }}
      >
        {params.checkId === undefined ? <option value="">Choose a check</option> : null}
        {reports.map((r) => (
          <option key={r.checkId} value={r.checkId}>
            {r.problem ? `${r.checkId} (unreadable)` : `${when(r.startedAt)}  ${site(r.startUrl)}`}
          </option>
        ))}
      </select>
    </label>
  );
}

function Home() {
  const reports = useReports();
  if (reports.isPending) return <Loading />;
  if (reports.isError) return <ErrorBox error={reports.error} />;
  if (reports.data.length === 0) {
    return (
      <Message title="No checks yet">
        Run one in a terminal, then reload this page:{" "}
        <code className="bg-line px-1.5 py-0.5 font-mono text-xs">
          shakedown check &lt;docs url&gt;
        </code>
      </Message>
    );
  }
  const newest = newestReadable(reports.data);
  if (!newest) {
    return (
      <Message title="None of the saved checks can be read">
        <ul className="mt-2 space-y-1 font-mono text-xs">
          {reports.data.map((r) => (
            <li key={r.checkId}>
              {r.checkId}: {r.problem}
            </li>
          ))}
        </ul>
      </Message>
    );
  }
  return <Navigate to="/checks/$checkId" params={{ checkId: newest.checkId }} replace />;
}

function CheckLayout() {
  const { checkId } = checkRoute.useParams();
  const report = useReport(checkId);
  useFragment(report.isSuccess);
  if (report.isPending) return <Loading />;
  if (report.isError) return <ErrorBox error={report.error} />;
  const tab = "border-b-2 border-transparent px-1 pb-1.5 text-dim hover:text-fg";
  return (
    <BundleContext.Provider value={report.data}>
      <CheckHeading bundle={report.data} />
      <nav aria-label="Check" className="mb-4 flex gap-4 border-b border-line font-mono text-sm">
        <Link
          to="/checks/$checkId"
          params={{ checkId }}
          activeOptions={{ exact: true }}
          className={tab}
          activeProps={{ className: "!border-accent !text-fg" }}
        >
          Overview
        </Link>
        {TABS.slice(1).map(({ path: to, label }) => (
          <Link
            key={to}
            to={to}
            params={{ checkId }}
            className={tab}
            activeProps={{ className: "!border-accent !text-fg" }}
          >
            {label}
          </Link>
        ))}
      </nav>
      <Outlet />
    </BundleContext.Provider>
  );
}

/**
 * Jump to the address's `#fragment` once the page that holds it has rendered.
 * The router scrolls on navigation, before a run's data has loaded, and a
 * route change doesn't update CSS `:target`. `location.replace` is a real
 * fragment navigation: it scrolls, sets `:target`, and adds no history entry.
 */
function useFragment(ready: boolean) {
  const hash = useLocation({ select: (l) => l.hash });
  useEffect(() => {
    if (!ready || hash === "") return;
    const target = document.getElementById(fragmentId(hash));
    if (target !== null && !target.matches(":target")) window.location.replace(`#${hash}`);
  }, [ready, hash]);
}

/** The element id a fragment names. `#50%` isn't valid encoding: take it as written. */
export function fragmentId(hash: string): string {
  try {
    return decodeURIComponent(hash);
  } catch {
    return hash;
  }
}

function Loading() {
  return <p className="font-mono text-sm text-dim">Loading…</p>;
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="max-w-2xl border border-line bg-panel p-4">
      <h1 className="mb-1 font-medium">{title}</h1>
      <div className="text-sm text-dim">{children}</div>
    </div>
  );
}

export function ErrorBox({ error }: { error: Error }) {
  const hint = error instanceof ApiError ? error.hint : undefined;
  return (
    <div role="alert" className="max-w-2xl border border-accent/60 bg-accent/10 p-4">
      <h1 className="mb-1 font-medium">Couldn't load this</h1>
      <p className="font-mono text-sm">{error.message}</p>
      {hint ? <p className="mt-1 text-sm text-dim">{hint}</p> : null}
    </div>
  );
}

function NotFound() {
  const share = useShare();
  return (
    <Message title="No such page">
      <Link to="/" className="text-fg hover:text-accent">
        {share ? "Go to the shared check" : "Go to the newest check"}
      </Link>
    </Message>
  );
}

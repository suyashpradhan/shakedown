# 0051. The dashboard: how it's built, served and tested

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0050](0050-report-bundle-and-view-server.md) (the report bundle and the server)

## Context

The spec's dashboard (Part E) is a React + Vite single-page app with TanStack Router and Query and Tailwind, "built into cli/dist/dashboard". It's dark and terminal-native, with monospace for data and one red accent. Its components "accept a report bundle as props", so Phase 5's hosted share pages can render the same thing.

Step 4.4 builds the shell and the first two pages, Overview and Tasks. Run detail, Findings, Fixes, Experiments, Compare and keyboard navigation follow in 4.5 to 4.7.

## Decision

### Dependencies

All in the private `@shakedown-dev/dashboard` package, pinned:

| Package | Version | Why |
|---|---|---|
| `react`, `react-dom` | 19.3.1 | The same React as Ink in the CLI |
| `@tanstack/react-router` | 1.170.46 | Typed routes and params |
| `@tanstack/react-query` | 5.108.4 | Loading, errors and caching for the API |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 | Styles |
| `@vitejs/plugin-react` | 6.3.1 | JSX in Vite |
| `@types/react-dom` | 19.3.0 | Types |

Router and Query are a few weeks old on purpose: their newest releases came out the day before. No chart library: the one chart, the trend, is a small SVG.

None of these become dependencies of the published CLI. Vite bundles them into three static files (about 350 KB of JavaScript, 12 KB of CSS, uncompressed), which ship inside `@shakedown-dev/cli` under `dist/dashboard/`.

### Pages take props; one module fetches

- `src/api.ts` is the only code that knows about `/api/...`. It turns the API's JSON error into an `ApiError` with the error's hint.
- `src/router.tsx` holds the routes and the glue. It loads data with TanStack Query and hands each page a bundle.
- `src/pages/*` take a `ReportBundle` (and, for the Overview, an optional list of checks) and nothing else. A share page renders `<OverviewPage bundle={uploaded} />`, without a listing, and the trend panel says it isn't available.
- `src/model/derive.ts` works out the numbers (pass rate per model, task rows joined with their manifests and scores, the trend, cost lines) as pure functions.

The dashboard imports types from `@shakedown-dev/schemas` only, with `import type`. It doesn't validate in the browser: the server already parsed every file with the schemas.

### Routes

| Path | Page |
|---|---|
| `/` | Takes you to the newest check that can be read. Says "No checks yet" with the command to run when there are none |
| `/checks/<checkId>` | Overview |
| `/checks/<checkId>/tasks` | Tasks; each task has an anchor (`#<taskId>`) the Overview links to |

They're real paths, not `#/` hashes, so they read well and Phase 5 can use the same ones. A check picker in the header lists every saved check, an unreadable one marked so.

### What the pages show

**Overview:**
- the Shakedown Score with what it counted;
- with no score, why not, and the command to get one: not analysed yet, or analysed before the score existed (`shakedown analyze <checkId>`); or nothing could be counted, where analysing again wouldn't help, so no command is shown;
- pass rate and score by task and by model, with error runs left out of the rate as the CLI does;
- the trend: the score across checks of the same host, oldest first, ending at this check. Checks before the score existed have no score, so when no check of the site has one, the trend shows the pass rate instead;
- cost by stage (only the stages that ran; the judge only when it was on), the total, budget, wall-clock time and runs.

**Tasks:** each task's prompt, limits, allowed hosts, the docs pages it was written from, each check described in a line, the judge's rubric, pass rate and score. A task whose files couldn't be read still shows, with the check's numbers.

Both pages list the bundle's `problems` at the top.

The trend only compares checks of the same host. A trend across different products means nothing.

### Look

Tailwind's theme defines seven colours: a near-black background, a panel and a line grey, foreground, dim and faint text, and the red accent. Red marks only what needs attention: failures, pass rates and scores under 50%, the page you're on, the current check on the trend. Data is in monospace.

### Serving

`pnpm build` runs `tsc -b`, then the dashboard's own build (`tsc` to check types, then `vite build` into `packages/cli/dist/dashboard`). `pnpm test` and `pnpm shakedown` build first, so the server never shows a stale dashboard. The dashboard build adds about 2 s.

When `shakedown view` starts, `loadDashboard` reads every built file into memory, keyed by the path it's served at (`/index.html`, `/assets/index-<hash>.js`). Requests are then answered:

1. `/api/...` as before (ADR 0050);
2. a path that is one of the built files: that file;
3. a path with a file extension that isn't one (`/assets/old.js`): 404, so a stale script never gets HTML in its place;
4. anything else: `index.html`, so reloading `/checks/<id>/tasks` works.

No request path is ever joined onto a folder on disk, so there's nothing to traverse.

A source checkout that hasn't been built shows a page saying to run `pnpm build`. The published package always has the dashboard.

### Content-Security-Policy

Every answer now carries:

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:;
connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

The pages show text that came from the product under test and from agents: prompts, check patterns, and in 4.5 HTTP bodies and trajectories. React escapes text. The policy is the second line of defence: no inline scripts, no inline styles, nothing loaded or sent anywhere but this server. Because inline `style` attributes are blocked too, sizes such as bar widths are SVG attributes. The browser console showed no violations on the five real checks.

### Tests

Vitest renders the pages to HTML in Node with `react-dom/server`, from a fixture bundle that a test parses with `ReportBundleSchema`, so the fixture can't drift from what the server sends. There are two helpers:
- `renderApp(path, data)`: the whole app with the API's answers preloaded;
- `renderPage(element)`: one page with props only, as a share page renders it.

Clicks, keys and navigation are left to the Playwright smoke test (step 4.8). No DOM library was added.

## Alternatives considered

- **Hash URLs (`/#/checks/...`).** They need no server fallback, but the URLs are uglier, and the fallback is four lines.
- **Plain CSS instead of Tailwind.** Two fewer dependencies, more hand-written CSS. The spec names Tailwind.
- **A hand-made router.** Fewer dependencies, but no typed params and search state, which Compare and filters will want.
- **Testing Library and happy-dom.** Clicks in Vitest, at the cost of two dev dependencies that overlap with Playwright.
- **Serving files from disk per request** (Hono's `serveStatic`). It works, but joins request paths onto a folder. Reading the few built files once at start makes traversal impossible by construction.
- **Validating the bundle in the browser with zod.** It would add zod to the bundle to recheck what the server checked a moment ago.
- **A chart library for the trend.** One line of points doesn't need one.

## Consequences

- Step 4.5 onwards add pages under `src/pages/` taking the bundle, plus `/api/runs/<id>` for Run detail.
- `pnpm shakedown …` takes about 2 s longer to start, because it builds the dashboard first.
- The dashboard can be developed with hot reload: run `shakedown view --port 4800` in one terminal and `pnpm dev` in `packages/dashboard` in another. Vite proxies `/api` to the server.
- The CLI package grows by about 360 KB unpacked (172 KB packed in all).

# @shakedown-dev/dashboard

The local dashboard that `shakedown view` serves ([ADR 0051](../../docs/decisions/0051-dashboard-shell.md)). It's a React + Vite single-page app with TanStack Router and Query and Tailwind. `pnpm build` at the root builds it into `packages/cli/dist/dashboard`. It isn't published on its own.

| Folder | What's in it |
|---|---|
| `src/api.ts` | The only code that calls the API |
| `src/router.tsx` | Routes, loading and errors; hands each page a report bundle |
| `src/pages/` | Pages that take a report bundle as props, so Phase 5's share pages can reuse them |
| `src/model/` | The numbers the pages show, as pure functions, and how they're formatted |
| `src/components/` | Pieces the pages share |
| `src/testing/` | A fixture bundle and helpers that render pages to HTML in tests |

To work on it with hot reload, run `shakedown view` on port 4800 in one terminal:

```bash
pnpm shakedown view --no-open --port 4800
```

Then, in another:

```bash
pnpm --filter @shakedown-dev/dashboard dev
```

Open the address Vite prints. It sends `/api` requests to the running `shakedown view`.

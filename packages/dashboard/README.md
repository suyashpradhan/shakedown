# @shakedown-dev/dashboard

The local dashboard that `shakedown view` serves. It's a React + Vite single-page app, built into `packages/cli/dist/dashboard` and not published on its own.

Empty until Phase 4. Its components will take a report bundle as props (types from `@shakedown-dev/schemas`) rather than fetching data themselves, so the hosted share pages can reuse them.

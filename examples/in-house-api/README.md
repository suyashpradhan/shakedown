# An in-house API

A team directory API that runs on your machine, with its own docs and its own key: the shape of an internal API that a company wants its developers, and their coding agents, to use correctly. Shakedown checks it the way it would check yours.

| File | What it is |
|---|---|
| `server.mjs` | The API, on `http://localhost:4010`. No dependencies. Prints every request it gets |
| `docs.md` | Its docs, served at `/docs`, with an `llms.txt` at `/llms.txt` |
| `shakedown.config.ts` | Writes allowed, as for a sandbox or a local copy of your API |
| `shakedown.readonly.config.ts` | The same key left read-only (the default), as for an API that only exists in production |
| `tasks/` | `list-design` reads; `add-member` writes |
| `solutions/` | A reference solution for each task |

## Setup

From the repository root, with Docker (or Podman) running and `OPENROUTER_API_KEY` in the root `.env`:

1. Make up a key. Shakedown reads `.env` next to the config, and so does the server:

   ```bash
   cp -n examples/in-house-api/.env.example examples/in-house-api/.env
   ```

   Then put any value after `TEAM_API_KEY=` in that file. (`-n` keeps a `.env` you already have.)

2. Start the API in its own terminal and leave it running:

   ```bash
   node --env-file=examples/in-house-api/.env examples/in-house-api/server.mjs
   ```

   On Linux, add `HOST=0.0.0.0` in front: Docker reaches this machine through its bridge, which a server on `127.0.0.1` doesn't answer.

3. Check that Shakedown can reach it:

   ```bash
   (set -a; . ./.env; set +a; pnpm shakedown doctor --config examples/in-house-api/shakedown.config.ts)
   ```

   It should show `TEAM_API_KEY … scoped to localhost` and `Reachable from Docker: … localhost:4010`.

## Check the docs, writes allowed

```bash
(set -a; . ./.env; set +a; pnpm shakedown check http://localhost:4010/docs --config examples/in-house-api/shakedown.config.ts -n 3 -r 1 --budget 1)
```

Shakedown reads the docs from your machine, writes 3 tasks, proves each with a reference solution in the sandbox, and runs an agent on each. The server's terminal shows every call the agents made. The members they add stay until you restart the server.

## Check it read-only

```bash
(set -a; . ./.env; set +a; pnpm shakedown run --config examples/in-house-api/shakedown.readonly.config.ts -r 1)
```

This runs the two hand-written tasks with the key read-only. `list-design` should pass. `add-member` should fail: the proxy answers the agent's `POST` with a 403 that says the key is read-only, and the server's terminal shows no `POST` at all.

`check` works read-only too: the task writer is told the key may only read, so it writes reading tasks.

## How it stays safe

- **The sandbox never holds the key.** It gets a placeholder in `TEAM_API_KEY`. The proxy swaps the real value in only on requests to `localhost`, the host the key is scoped to, and records the placeholder.
- **Only port 4010.** `allowHosts: ["localhost:4010"]` opens that port on your machine and no other.
- **Plain `http` is fine here.** Over the internet a key is only ever sent over HTTPS. A request to `localhost` goes from the proxy's container to your machine and no further, so the key is swapped in over plain `http` too.

## Cost

`check` with `-n 3 -r 1` makes 3 agent runs, plus writing the tasks, the analysis and any fixes, all within `--budget 1` ($1). The read-only `run` is 2 agent runs. The docs page is short, so each run costs a fraction of a cent with Claude Haiku 5.5.

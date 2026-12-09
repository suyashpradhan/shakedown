# 0075. Toolchain profiles: sandboxes for Python, Go, React and the rest

- Status: accepted
- Date: 2026-12-07
- Builds on: [ADR 0019](0019-sandbox-image.md) (the sandbox image), [ADR 0025](0025-proxying-library-agents.md) (proxying library agents), [ADR 0031](0031-proving-generated-tasks.md) (proving tasks)

## Context

The sandbox image is Node with curl, git and ripgrep, plus OpenCode. An agent in it can call an HTTP API with `curl` or write JavaScript. It can't write and run Python or Go: there's no interpreter or compiler. It can't install packages either, because registries aren't on the allowed hosts unless a config adds them.

Many docs aren't about an HTTP API:

- A **Python SDK's** docs need tasks like "upload a file with the SDK", solved by running Python.
- A **Go library's** docs need a Go toolchain and module downloads.
- A **React component library** (Material UI, say) needs `npm install @mui/material`, then code that builds and renders.
- **React Native** docs need a project that builds and typechecks. A real device or emulator is out of reach in a container.

What the agent can run decides which docs Shakedown can test at all.

## Options

1. **One large image with every toolchain.** Simple to choose, but gigabytes to download, slow to build, and every run pays for every language.
2. **Profiles: one image per toolchain, on a shared base,** chosen by the config or the task. Each profile also allows its package registry.
3. **Bring your own image, only.** Maximum freedom, and every team rebuilds the safety parts (the proxy settings, the CA certificate, the Node preload) and can get them wrong.

## Decision

Option 2, with option 3 as an escape hatch on top of our base.

| Profile | Adds to the base | Registries allowed (read-only, no keys) |
|---|---|---|
| `node` (default, today's image) | Node, npm, pnpm | `registry.npmjs.org` |
| `python` | Python 3, pip, uv | `pypi.org`, `files.pythonhosted.org` |
| `go` | Go | `proxy.golang.org`, `sum.golang.org` |
| `custom` | a Dockerfile in the repository, `FROM` our base | whatever the config lists |

- **The base image holds everything that keeps a run safe and honest:** OpenCode, the proxy variables, the CA certificate, and the preload from ADR 0025. Profiles only add toolchains. A custom image must start `FROM` the base, and the run checks the base's label, so the safety parts can't be dropped by accident.
- **Choosing a profile:** `sandbox: { profile: "python" }` in the config sets the default. A task can set its own (`toolchain: go`). The task writer is told the profile and writes solutions and checks in that language.
- **Registries are read-only.** Package installs are `GET` requests. Under [ADR 0069](0069-read-only-keys.md) a registry host refuses `PUT`, so an agent can't publish a package.
- **Proving uses the task's profile** (ADR 0031), so a Python task is proven in the Python image before agents try it.
- **The same image-tag rule as today** (ADR 0019): a profile's tag is the hash of its build files, so a change rebuilds only that profile.
- **Frontend checks run headless.** A React task is checked by building it and running its tests, with jsdom or a headless browser in a later `node-browser` profile. React Native is checked by building and typechecking; device behaviour is out of scope, and the docs say so.

## Consequences

- Docs for Python, Go and frontend libraries become testable, and each run downloads only its own toolchain.
- **More images to build and keep current.** Each profile pins its toolchain version like the base pins Node, and the pack test builds the default profile only. The others are built in CI on changes to their files.
- **Package installs take time and network.** The first `npm install` of a large library makes a run slower and adds requests to the recording. Caching packages between runs is a later decision. It must not leak one run's state into another.
- Allowing a registry means agents can install any package from it, including a typo-squatted one. Installs happen inside the throwaway sandbox, with no real keys, so the damage is limited to that run. The recording shows every package fetched.

## As built (step 8.3)

- **Images.** `node` is the existing sandbox image, now the base. It labels itself `io.github.suyashpradhan.shakedown.sandbox-base=<its tag>`, and profile images inherit the label. `python` (Debian's Python 3.11, pip, uv 0.13.13) and `go` (Go 1.27.4) build `FROM ${SHAKEDOWN_BASE}`, a build argument Shakedown fills with the base's tag. A profile's tag hashes its own files plus the base's tag, so a new base rebuilds every profile.
- **The base trusts only the run's proxy certificate.** Build steps can't download over HTTPS through the system store, so Go is copied from the digest-pinned `golang` image (a multi-stage build), and pip uses its own bundled certificates at build time. At run time `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `PIP_CERT` and `UV_SYSTEM_CERTS` point Python tools at the proxy's certificate; Go reads the system store.
- **Custom images** are a Dockerfile named by `sandbox.dockerfile`, relative to the config; its folder is the build context (at most 2000 files, skipping `.git`, `node_modules` and `.shakedown`). After building, or finding an existing image, Shakedown reads the base label and refuses (`INVALID_CONFIG`) an image not built on the current base, with the two lines to add.
- **Choosing.** A task's `toolchain`, else `sandbox.profile`, else `node`. Every image the run's tasks need is built before the first run starts. `sandbox` has no default in the parsed config, so existing configs keep their hash.
- **Registries.** Each run allows its profile's registries. Any known registry host, however it was allowed (profile, task `hosts`, `allowHosts`, a key), gets `GET`, `HEAD` and `OPTIONS` only: a key that says `methods: "any"` doesn't widen it. A `PUT` gets the proxy's 403 and is recorded.
- **Changed for `node`.** The npm registry is now always allowed, read-only, for node runs. Before, it was allowed only when a task listed it. That widens what an agent can reach, but only to reads from a public registry with no key.
- **The task writer** is told the profile's tools, writes the solution in the docs' language, and records `toolchain` on tasks for profiles other than `node`. A task that calls an API still needs an `httpRequestMade` check; a local library (a component, a parser) needs only command checks that run real code. Frontend code is checked headless (build, type-check, jsdom). Proving runs in the task's profile, because it uses the same orchestrator.
- **Tests.** Real images behind the real proxy on an internal network: Python, pip, uv and Go all reach an allowed host through the proxy and trust its certificate (the host doesn't exist, so the proxy's 502 proves the TLS path with no internet); a `PUT` to the npm registry gets 403 while a `GET` passes the proxy; a custom image `FROM` the base builds and one built on another image is refused. Through the orchestrator, a YAML config with `profile: python` runs a default task in Python, a `toolchain: go` task in Go, and a `toolchain: node` task in the node image (which has no Python). Six break-and-restore checks.
- **Paid proof** ($0.23 in total): a Python task from the httpx docs was generated and proven in the Python image, and an agent passed it, installing httpx from PyPI through the read-only registry. A React task from the react-hot-toast docs (several Toasters, checked by a jsdom test) was generated, failed its first proof, was repaired and proven, and an agent run it: it failed on an over-strict `fileContains` check (it wanted a literal `toasterId="sidebar"`; the agent used a constant). The toolchain worked; the check was a task-quality issue, which is what `shakedown review` is for.
- **Not done:** a `node-browser` profile with a real headless browser; caching packages between runs; building the Python and Go images in the pack test (the Docker test suite builds them).

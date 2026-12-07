# 0075. Toolchain profiles: sandboxes for Python, Go, React and the rest

- Status: proposed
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

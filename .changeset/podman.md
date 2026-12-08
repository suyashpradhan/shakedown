---
"@shakedownhq/runner": minor
"@shakedownhq/core": minor
---

Podman is tested (ADR 0072). `doctor` names the product behind the engine, e.g. "(Podman 6.2.1)" or "(Docker Desktop 4.100.1)". On Podman, images build with Podman's own builder instead of a BuildKit container. If Docker Hub refuses the login the `docker` CLI passes to Podman, the error names the `podman pull` command that gets past it.

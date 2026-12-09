---
"@shakedownhq/shakedown": minor
"@shakedownhq/core": minor
"@shakedownhq/runner": minor
"@shakedownhq/schemas": minor
"@shakedownhq/cli": minor
---

Toolchain profiles: `sandbox: { profile: "python" }` (or `go`, or `custom` with a `dockerfile` built on Shakedown's base) gives agents that language and read-only access to its package registry. A task can choose its own with `toolchain:`. `shakedown generate` writes tasks for the config's profile. Registries never accept writes, so an agent can install a package but not publish one. Node runs can now always read the npm registry.
